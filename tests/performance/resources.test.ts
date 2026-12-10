import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listEvents, listPublicEvents } from '../../src/worker/features/events/repository';
import { publicMonitors, type PublicMonitorRow } from '../../src/worker/features/status/aggregation';
import { getHistory, getStatus } from '../../src/worker/features/status/queries';
import { runScheduled } from '../../src/worker/features/monitors/scheduler';
import { DAY, HOUR, utcDay } from '../../src/worker/lib/time';
import {
  databaseFixture,
  environment,
  httpConfig,
  resetDatabase,
  success,
  timestamp,
} from '../support/fixtures';
import { baselineMonitors, baselinePublicEvents, medianMs } from './baseline';
import { wrapDatabase } from '../support/database';

describe('resource usage on isolated D1 data', () => {
  let fixture: Awaited<ReturnType<typeof databaseFixture>>;
  beforeAll(async () => {
    fixture = await databaseFixture();
  });
  afterAll(async () => {
    await fixture?.dispose();
  });
  beforeEach(async () => {
    await resetDatabase(fixture.db);
  });

  async function seedMonitors(count: number) {
    await fixture.db
      .prepare(
        `WITH RECURSIVE n(x) AS (
      VALUES(0) UNION ALL SELECT x + 1 FROM n WHERE x + 1 < ?
    ) INSERT INTO monitors(id, name, type, config_json, timeout_seconds, created_at, updated_at)
      SELECT printf('m%04d', x), printf('Monitor %04d', x), 'http', ?, 10, ?, ? FROM n`,
      )
      .bind(count, JSON.stringify(httpConfig), timestamp, timestamp)
      .run();
  }

  function captureBatches() {
    const batches: D1Result[][] = [];
    const db = wrapDatabase(fixture.db, {
      batch: async <T>(statements: D1PreparedStatement[]) => {
        const results = await fixture.db.batch<T>(statements);
        batches.push(results);
        return results;
      },
    });
    return { db, batches };
  }

  it.each([10, 100, 500])(
    'aggregates %s monitors with 90 daily rows each without changing the response',
    async (count) => {
      await seedMonitors(count);
      const today = Math.floor(timestamp / DAY);
      const days = Array.from({ length: 90 }, (_, i) => today - 89 + i);
      const packed = (successful: number) =>
        JSON.stringify(Object.fromEntries(days.map((day) => [day % 90, [day, 1440, successful]])));
      const ids = Array.from({ length: count }, (_, i) => `m${String(i).padStart(4, '0')}`);
      const sample = fixture.db.prepare(`INSERT INTO check_results
        (monitor_id, monitor_version, scheduled_at, checked_at, ok, latency_ms, http_status)
        VALUES (?, 1, ?2, ?2, 1, 42, 200)`);
      await fixture.db.batch([
        sample.bind(ids[0], timestamp),
        sample.bind(ids[count - 1], timestamp),
        fixture.db
          .prepare(
            `UPDATE monitors SET daily_counts = CASE WHEN CAST(substr(id, 2) AS INTEGER) % 2 = 0
          THEN ? ELSE ? END, oldest_stats_day = ?`,
          )
          .bind(packed(1439), packed(1000), days[0]),
      ]);
      const { db, batches } = captureBatches();
      const response = await getStatus(environment(db), timestamp);
      const snapshot = batches.find((batch) => batch.length === 2)!;
      const rows = snapshot[0].results as unknown as PublicMonitorRow[];
      const daily = ids.flatMap((id, i) =>
        days.map((day) => ({
          monitor_id: id,
          day: utcDay(day * DAY),
          total: 1440,
          successful: i % 2 ? 1000 : 1439,
        })),
      );
      const expected = baselineMonitors(rows, daily, timestamp);
      expect(response).toEqual({
        groups: [],
        ungrouped: { id: '__ungrouped__', sortOrder: 0 },
        events: [],
        siteName: 'Test Status',
        generatedAt: timestamp,
        pageRefreshSeconds: 30,
        monitors: expected,
      });
      expect(response.monitors).toHaveLength(count);
      expect(rows[0]).not.toHaveProperty('config_json');
      expect(rows[0]).not.toHaveProperty('timeout_seconds');
      expect(snapshot[0].meta.rows_read).toBeLessThanOrEqual(count * 4);
      for (const index of [0, count - 1]) {
        expect(await getHistory(environment(db), ids[index], timestamp)).toEqual({
          events: [],
          siteName: 'Test Status',
          pageRefreshSeconds: 30,
          generatedAt: timestamp,
          monitor: expected[index],
          checks: [success(timestamp)],
        });
      }
      console.info(
        JSON.stringify({
          benchmark: 'status_aggregation',
          monitors: count,
          dailyRows: daily.length,
          baselineMs: medianMs(() => baselineMonitors(rows, daily, timestamp)),
          optimizedMs: medianMs(() => publicMonitors(rows, timestamp)),
          snapshotRowsRead: snapshot[0].meta.rows_read,
          snapshotRowsWritten: snapshot.reduce((sum, query) => sum + query.meta.rows_written, 0),
        }),
      );
    },
  );

  it('reads fewer than 100 parent rows for five open events among ten thousand events', async () => {
    await seedMonitors(1);
    await fixture.db
      .prepare(
        `WITH RECURSIVE n(x) AS (
      VALUES(1) UNION ALL SELECT x + 1 FROM n WHERE x < 10000
    ) INSERT INTO events(id, title, body, type, source, status, started_at, created_at, updated_at)
      SELECT printf('e%05d', x), 'Incident', 'Body', 'incident', 'manual',
        CASE WHEN x <= 5 THEN 'open' ELSE 'resolved' END, x, x, x FROM n`,
      )
      .run();
    await fixture.db
      .prepare(
        `INSERT INTO event_monitors(event_id, monitor_key, monitor_id, monitor_name)
      SELECT id, 'm0000', 'm0000', 'Monitor 0000' FROM events
      WHERE CAST(substr(id, 2) AS INTEGER) % 100 = 0 OR status = 'open'`,
      )
      .run();
    await fixture.db
      .prepare(
        `INSERT INTO event_updates(id, event_id, title, body, source, created_at)
      SELECT 'update-' || id, id, 'Updated', 'Progress', 'manual', updated_at FROM events`,
      )
      .run();
    const baseline = await fixture.db.prepare(baselinePublicEvents).all<{ id: string }>();
    const { db, batches } = captureBatches();
    const events = await listPublicEvents(db);
    expect(events.map((event) => event.id)).toEqual(baseline.results.map((event) => event.id));
    expect(events).toHaveLength(25);
    expect(events.every((event) => event.updates.length === 1)).toBe(true);
    const [parents] = batches[0];
    expect(parents.meta.rows_read).toBeLessThan(100);
    const adminCapture = captureBatches();
    const admin = await listEvents(adminCapture.db);
    expect(admin.events.map((event) => event.id)).toEqual(events.map((event) => event.id));
    expect(admin.events.every((event) => event.version === 1 && event.updates.length === 1)).toBe(true);
    expect(adminCapture.batches[0][0].meta.rows_read).toBeLessThan(100);
    const next = await listEvents(adminCapture.db, { cursor: admin.nextCursor! });
    expect(next.events).toHaveLength(25);
    expect(next.events.filter((event) => event.status === 'open')).toEqual(
      admin.events.filter((event) => event.status === 'open'),
    );
    const closedIds = [...admin.events, ...next.events]
      .filter((event) => event.status !== 'open')
      .map((event) => event.id);
    expect(new Set(closedIds).size).toBe(40);
    console.info(
      JSON.stringify({
        benchmark: 'admin_events',
        events: 10000,
        returned: admin.events.length,
        parentRowsRead: adminCapture.batches[0][0].meta.rows_read,
        nextPageParentRowsRead: adminCapture.batches[1][0].meta.rows_read,
        fullSnapshotRowsRead: adminCapture.batches[0].reduce((sum, query) => sum + query.meta.rows_read, 0),
      }),
    );
    const scoped = await listPublicEvents(db, 'm0000');
    expect(scoped).toHaveLength(25);
    expect(scoped.every((event) => event.monitors[0]?.id === 'm0000')).toBe(true);
    expect(batches[1][0].meta.rows_read).toBeLessThan(1000);
    const scopeReads = batches[1][0].meta.rows_read;
    await fixture.db
      .prepare(
        `INSERT INTO events(id, title, body, type, source, status, started_at, created_at, updated_at)
      SELECT 'other-' || id, title, body, type, source, status, started_at, created_at, updated_at FROM events`,
      )
      .run();
    expect(await listPublicEvents(db, 'm0000')).toEqual(scoped);
    expect(batches[2][0].meta.rows_read).toBe(scopeReads);
    console.info(
      JSON.stringify({
        benchmark: 'public_events',
        events: 10000,
        returned: events.length,
        baselineParentRowsRead: baseline.meta.rows_read,
        optimizedParentRowsRead: parents.meta.rows_read,
        fullSnapshotRowsRead: batches[0].reduce((sum, query) => sum + query.meta.rows_read, 0),
        fullSnapshotRowsWritten: batches[0].reduce((sum, query) => sum + query.meta.rows_written, 0),
        scopedParentRowsRead: scopeReads,
      }),
    );
  });

  it('measures same-hour writes, rollover, replay, incident transitions and whole-hour expiry', async () => {
    await seedMonitors(1);
    const insert = fixture.db.prepare(`INSERT INTO check_results
      (monitor_id, monitor_version, scheduled_at, checked_at, ok, latency_ms)
      VALUES ('m0000', 1, ?1, ?1, ?2, 42)`);
    const record = (minute: number, ok = true) => insert.bind(timestamp + minute * 60_000, Number(ok)).run();
    const first = await record(0);
    const steady = await record(1);
    const replay = await record(1);
    expect(steady.meta.rows_written).toBeGreaterThan(0);
    expect(steady.meta.rows_written).toBeLessThanOrEqual(3);
    expect(replay.meta.rows_written).toBe(0);
    expect(await fixture.db.prepare('SELECT total, successful FROM daily_stats').first()).toEqual({
      total: 2,
      successful: 2,
    });
    const newHour = await record(60);
    const outage = await record(61, false);
    for (let minute = 62; minute < 66; minute++) await record(minute, false);
    const incident = await record(66, false);
    const recovery = await record(67);
    expect(await fixture.db.prepare('SELECT status FROM events').first('status')).toBe('resolved');
    const { db, batches } = captureBatches();
    await fixture.db.prepare('UPDATE monitors SET enabled = 0').run();
    const expired = timestamp + 7 * DAY + 2 * HOUR;
    await runScheduled(
      { DB: db },
      expired,
      async () => success(),
      () => expired,
    );
    const cleanup = batches.find((batch) => batch.length === 4)![1];
    expect(await fixture.db.prepare('SELECT COUNT(*) AS n FROM check_hours').first('n')).toBe(0);
    console.info(
      JSON.stringify({
        benchmark: 'check_lifecycle',
        ...Object.fromEntries(
          Object.entries({ first, steady, replay, newHour, outage, incident, recovery, cleanup }).map(
            ([name, { meta }]) => [name, { read: meta.rows_read, written: meta.rows_written }],
          ),
        ),
      }),
    );
  });
});
