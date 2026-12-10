import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { getHistory } from '../../src/worker/features/status/queries';
import { DAY } from '../../src/worker/lib/time';
import { wrapDatabase } from '../support/database';
import { databaseFixture, environment, httpConfig, timestamp } from '../support/fixtures';

const monitorId = 'd97155ac-2493-40be-ac76-5840f127d95d';
const sampleCount = 7 * 1440;
const firstTime = timestamp - (sampleCount - 1) * 60_000;
const runCount = 7;

async function seedWeek(db: D1Database) {
  await db
    .prepare(
      `INSERT INTO monitors(id, name, type, config_json, timeout_seconds, created_at, updated_at)
    VALUES (?, 'Monitor', 'http', ?, 10, ?, ?)`,
    )
    .bind(monitorId, JSON.stringify(httpConfig), firstTime, firstTime)
    .run();
  const insert = db.prepare(`WITH RECURSIVE minutes(i) AS (
      SELECT CAST(?1 AS INTEGER) UNION ALL SELECT i + 1 FROM minutes WHERE i + 1 < ?2
    ) INSERT INTO check_results(monitor_id, monitor_version, scheduled_at, checked_at, ok, latency_ms, http_status, error_code)
    SELECT ?3, 1, ?4 + i * 60000, ?4 + i * 60000, i % 97 != 0, 10 + i % 101,
      CASE WHEN i % 97 = 0 THEN 503 ELSE 200 END, CASE WHEN i % 97 = 0 THEN 'unexpected_status' END
    FROM minutes`);
  for (let i = 0; i < sampleCount; i += 240) await insert.bind(i, i + 240, monitorId, firstTime).run();
  return (await db.prepare('SELECT id FROM monitors LIMIT 1').all()).meta.size_after;
}

interface SnapshotMeasurement {
  elapsedMs: number;
  detail: D1Meta;
}

function observeSnapshot(db: D1Database, measurements: SnapshotMeasurement[]) {
  let started: number | undefined;
  let recorded = false;
  return wrapDatabase(db, {
    prepare(query) {
      started ??= performance.now();
      return db.prepare(query);
    },
    async batch<T>(statements: D1PreparedStatement[]) {
      const results = await db.batch<T>(statements);
      // Both layouts return the detail rows in the second result of their first batch.
      if (!recorded && started !== undefined) {
        const elapsedMs = performance.now() - started;
        expect(results).toHaveLength(2);
        measurements.push({ elapsedMs, detail: results[1].meta });
        recorded = true;
      }
      return results;
    },
  });
}

function metrics(bytes: number, measurements: SnapshotMeasurement[]) {
  expect(measurements).toHaveLength(runCount);
  const durations = measurements.map(({ detail }) => detail.duration).sort((a, b) => a - b);
  const snapshotMs = measurements.map(({ elapsedMs }) => elapsedMs).sort((a, b) => a - b);
  const median = Math.floor(measurements.length / 2);
  return {
    bytes,
    rowsRead: measurements[0].detail.rows_read,
    medianSqlMs: durations[median],
    medianSnapshotMs: Number(snapshotMs[median].toFixed(3)),
  };
}

it('reads 1,441 complete samples from at most 25 hour rows in a seven-day database', async () => {
  const current = await databaseFixture();
  const expected = Array.from({ length: 1441 }, (_, index) => {
    const minute = sampleCount - 1441 + index;
    const ok = minute % 97 !== 0;
    return {
      checkedAt: firstTime + minute * 60_000,
      ok,
      latencyMs: 10 + (minute % 101),
      httpStatus: ok ? 200 : 503,
      errorCode: ok ? null : 'unexpected_status',
    };
  });
  try {
    const bytes = await seedWeek(current.db);
    const measurements: SnapshotMeasurement[] = [];
    for (let run = 0; run < runCount; run++) {
      const observed = observeSnapshot(current.db, measurements);
      const history = await getHistory(environment(observed), monitorId, timestamp);
      expect(history?.checks).toEqual(expected);
    }
    for (const { detail } of measurements) {
      expect(detail.rows_read).toBeGreaterThan(0);
      expect(detail.rows_read).toBeLessThanOrEqual(25);
      expect(detail.rows_written).toBe(0);
    }
    console.info(JSON.stringify({ benchmark: 'seven_days_hourly', ...metrics(bytes, measurements) }));
  } finally {
    await current.dispose();
  }

  // Supply a directory containing the original migration to repeat the same workload on the old layout.
  const baselineDir = process.env.UPTIME_BENCHMARK_BASELINE_DIR;
  if (baselineDir) {
    const baseline = await databaseFixture(pathToFileURL(resolve(baselineDir) + sep));
    try {
      const bytes = await seedWeek(baseline.db);
      const measurements: SnapshotMeasurement[] = [];
      for (let run = 0; run < runCount; run++) {
        const observed = observeSnapshot(baseline.db, measurements);
        await observed
          .prepare(
            `SELECT id, name, group_id, type, enabled, interval_minutes,
          last_checked_at, last_ok, last_latency_ms FROM monitors WHERE id = ?`,
          )
          .bind(monitorId)
          .first();
        const [, result] = await observed.batch<Record<string, unknown>>([
          observed
            .prepare('SELECT * FROM daily_stats WHERE monitor_id = ? AND day >= ? ORDER BY day')
            .bind(monitorId, new Date(timestamp - 89 * DAY).toISOString().slice(0, 10)),
          observed
            .prepare(
              `SELECT checked_at, ok, latency_ms, http_status, error_code
            FROM check_results WHERE monitor_id = ? AND checked_at >= ? ORDER BY checked_at DESC`,
            )
            .bind(monitorId, timestamp - DAY),
        ]);
        expect(
          result.results.reverse().map((row) => ({
            checkedAt: row.checked_at,
            ok: row.ok === 1,
            latencyMs: row.latency_ms,
            httpStatus: row.http_status,
            errorCode: row.error_code,
          })),
        ).toEqual(expected);
      }
      console.info(JSON.stringify({ benchmark: 'seven_days_original', ...metrics(bytes, measurements) }));
    } finally {
      await baseline.dispose();
    }
  }
}, 30_000);
