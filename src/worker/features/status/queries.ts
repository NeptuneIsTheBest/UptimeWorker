import type { HistoryResponse, StatusResponse } from '../../../shared/status/types';
import type { MonitorGroup } from '../../../shared/groups/types';
import type { ProbeResult } from '../../../shared/monitors/types';
import type { Env } from '../../types';
import { getPageRefreshSeconds } from '../settings/repository';
import { groupListing, prepareGroupOrder } from '../groups/repository';
import { listPublicEvents } from '../events/repository';
import { monitorsInDisplayOrder } from '../monitors/repository';
import { DAY, hourStart } from '../../lib/time';
import { publicMonitors, type PublicMonitorRow } from './aggregation';

const PUBLIC_MONITOR_COLUMNS = `m.id, m.name, m.group_id, m.type, m.enabled,
  m.interval_minutes, m.last_checked_at, m.last_ok, m.last_latency_ms, m.daily_counts`;

interface HourRow {
  hour_start: number;
  samples: string;
}

type HourSample = [
  version: number,
  offset: number,
  ok: number,
  latencyMs: number,
  httpStatus: number | null,
  errorCode: ProbeResult['errorCode'],
];

function historyChecks(hours: HourRow[], since: number, now: number): ProbeResult[] {
  const checks: ProbeResult[] = [];
  for (const hour of hours) {
    const samples: Record<string, HourSample> = JSON.parse(hour.samples);
    // Match the previous chronological order, including ties in checked_at.
    const ordered = Object.entries(samples).sort(
      ([a, left], [b, right]) => left[1] - right[1] || Number(a) - Number(b),
    );
    for (const [, [, offset, ok, latencyMs, httpStatus, errorCode]] of ordered) {
      const checkedAt = hour.hour_start + offset;
      if (checkedAt >= since && checkedAt <= now)
        checks.push({ checkedAt, ok: ok === 1, latencyMs, httpStatus, errorCode });
    }
  }
  return checks;
}

export async function getStatus(env: Env, now = Date.now()): Promise<StatusResponse> {
  const [[monitors, order], pageRefreshSeconds, events] = await Promise.all([
    env.DB.batch([
      env.DB.prepare(`SELECT ${PUBLIC_MONITOR_COLUMNS} ${monitorsInDisplayOrder}`),
      prepareGroupOrder(env.DB),
    ]),
    getPageRefreshSeconds(env.DB),
    listPublicEvents(env.DB),
  ]);
  const { groups, ungrouped } = groupListing(order.results as unknown as MonitorGroup[]);
  return {
    groups: groups.map(({ version: _version, ...group }) => group),
    ungrouped: { id: ungrouped.id, sortOrder: ungrouped.sortOrder },
    events,
    siteName: env.SITE_NAME || 'UptimeWorker',
    pageRefreshSeconds,
    generatedAt: now,
    monitors: publicMonitors(monitors.results as unknown as PublicMonitorRow[], now),
  };
}
export async function getHistory(env: Env, id: string, now = Date.now()): Promise<HistoryResponse | null> {
  const db = env.DB;
  const since = now - DAY;
  const [monitor, hours] = await db.batch([
    db.prepare(`SELECT ${PUBLIC_MONITOR_COLUMNS} FROM monitors m WHERE m.id = ?`).bind(id),
    db
      .prepare(
        `SELECT hour_start, samples FROM check_hours
      WHERE monitor_id = ? AND hour_start BETWEEN ? AND ? ORDER BY hour_start`,
      )
      .bind(id, hourStart(since), hourStart(now)),
  ]);
  const row = monitor.results[0] as PublicMonitorRow | undefined;
  if (!row) return null;
  const [pageRefreshSeconds, events] = await Promise.all([
    getPageRefreshSeconds(db),
    listPublicEvents(db, id),
  ]);
  return {
    events,
    siteName: env.SITE_NAME || 'UptimeWorker',
    monitor: publicMonitors([row], now)[0],
    pageRefreshSeconds,
    generatedAt: now,
    checks: historyChecks(hours.results as HourRow[], since, now),
  };
}
