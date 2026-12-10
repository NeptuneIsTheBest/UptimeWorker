import type { ProbeResult } from '../../../shared/monitors/types';
import { monitorConfig } from './repository';
import { DAY, hourStart } from '../../lib/time';
import type { Env } from '../../types';
import type { ProbeMonitorRow, Probe } from './types';
import { getProbeSnapshot } from './snapshot';
import { createProbeBudget } from '../../../shared/settings/performance';

const SLOT = 60_000;

interface RunMetrics {
  claimed: boolean;
  checked: number;
  stored: number;
  rowsRead: number;
  rowsWritten: number;
  elapsedMs: number;
}

async function mapConcurrent<T, U>(
  values: T[],
  concurrency: number,
  work: (value: T) => Promise<U>,
): Promise<U[]> {
  const result: U[] = new Array(values.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, async () => {
      while (next < values.length) {
        const index = next++;
        result[index] = await work(values[index]);
      }
    }),
  );
  return result;
}

export async function runScheduled(
  env: Pick<Env, 'DB'>,
  scheduledTime: number,
  probe: Probe,
  now = () => Date.now(),
): Promise<RunMetrics> {
  const started = now();
  const slot = Math.floor(scheduledTime / SLOT) * SLOT;
  const owner = crypto.randomUUID();
  const metrics: RunMetrics = {
    claimed: false,
    checked: 0,
    stored: 0,
    rowsRead: 0,
    rowsWritten: 0,
    elapsedMs: 0,
  };
  const count = (results: Pick<D1Result, 'meta'>[]) =>
    results.forEach(({ meta }) => {
      metrics.rowsRead += meta.rows_read ?? 0;
      metrics.rowsWritten += meta.rows_written ?? 0;
    });
  const lease = await env.DB.prepare(
    `UPDATE scheduler_state SET lease_owner = ?, lease_until = ?
    WHERE id = 1 AND lease_until <= ? AND last_completed_slot < ? RETURNING id`,
  )
    .bind(owner, started + 240_000, started, slot)
    .all();
  count([lease]);
  if (!lease.results.length) return metrics;
  metrics.claimed = true;
  let released = false;
  try {
    const { monitors, options, performance, reads } = await getProbeSnapshot(env.DB, { slot });
    count(reads);
    const budget = createProbeBudget(performance, started);
    const failed: ProbeMonitorRow[] = [];
    const results = await mapConcurrent(
      monitors,
      performance.concurrency,
      async (row): Promise<{ row: ProbeMonitorRow; result: ProbeResult } | null> => {
        if (budget.reserve({ type: row.type, timeoutSeconds: row.timeout_seconds }, now())) return null;
        try {
          return { row, result: await probe(monitorConfig(row), options) };
        } catch {
          console.error(JSON.stringify({ event: 'probe_internal_error', monitorId: row.id }));
          failed.push(row);
          return null;
        }
      },
    );
    const completed = results.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    metrics.checked = completed.length;
    if (completed.length || failed.length) {
      const writes = await env.DB.batch([
        ...completed.map(({ row, result }) =>
          env.DB.prepare(
            `
        INSERT INTO check_results (monitor_id, monitor_version, scheduled_at, checked_at, ok, latency_ms, http_status, error_code)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM scheduler_state WHERE id = 1 AND lease_owner = ? AND lease_until > ?)`,
          ).bind(
            row.id,
            row.version,
            slot,
            result.checkedAt,
            Number(result.ok),
            result.latencyMs,
            result.httpStatus,
            result.errorCode,
            owner,
            now(),
          ),
        ),
        ...failed.map((row) =>
          env.DB.prepare(
            `UPDATE monitors SET next_check_at = ?
          WHERE id = ? AND version = ? AND enabled = 1
          AND EXISTS (SELECT 1 FROM scheduler_state WHERE id = 1 AND lease_owner = ? AND lease_until > ?)`,
          ).bind(slot + SLOT, row.id, row.version, owner, now()),
        ),
      ]);
      count(writes);
      metrics.stored = writes.slice(0, completed.length).filter((write) => write.meta.changes > 0).length;
    }
    // A bounded cleanup each tick catches up after long downtimes without a large transaction.
    const cleanupTime = now();
    const housekeeping = await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM event_suppressions WHERE id IN
        (SELECT id FROM event_suppressions WHERE ends_at < ? ORDER BY ends_at LIMIT 100)`,
      ).bind(cleanupTime - 7 * DAY),
      env.DB.prepare(
        `DELETE FROM check_hours WHERE (monitor_id, hour_start) IN
        (SELECT monitor_id, hour_start FROM check_hours WHERE hour_start < ? ORDER BY hour_start LIMIT 500)`,
      ).bind(hourStart(cleanupTime - 7 * DAY)),
      env.DB.prepare(
        `UPDATE monitors SET (daily_counts, oldest_stats_day) = (
          SELECT json_group_object(key, json(value)), MIN(value ->> 0)
          FROM json_each(monitors.daily_counts) WHERE (value ->> 0) >= ?1
        ) WHERE id IN (SELECT id FROM monitors WHERE oldest_stats_day < ?1 ORDER BY oldest_stats_day LIMIT 100)`,
      ).bind(Math.floor(cleanupTime / DAY) - 89),
      env.DB.prepare(
        `UPDATE scheduler_state SET last_completed_slot = ?, lease_until = 0, lease_owner = NULL
        WHERE id = 1 AND lease_owner = ? AND lease_until > ?`,
      ).bind(slot, owner, now()),
    ]);
    count(housekeeping);
    released = housekeeping[3].meta.changes > 0;
    return metrics;
  } finally {
    if (!released) {
      const release = await env.DB.prepare(
        'UPDATE scheduler_state SET lease_until = 0, lease_owner = NULL WHERE id = 1 AND lease_owner = ?',
      )
        .bind(owner)
        .run();
      count([release]);
    }
    metrics.elapsedMs = Math.max(0, now() - started);
    console.info(JSON.stringify({ event: 'scheduled_run', ...metrics }));
  }
}
