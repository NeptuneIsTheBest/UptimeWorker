import type { DailyStat, PublicMonitor } from '../../../shared/monitors/types';
import { DAY, utcDay } from '../../lib/time';
import { currentStatus } from '../monitors/repository';
import type { MonitorRow } from '../monitors/types';

export type PublicMonitorRow = Pick<
  MonitorRow,
  | 'id'
  | 'name'
  | 'group_id'
  | 'type'
  | 'enabled'
  | 'interval_minutes'
  | 'last_checked_at'
  | 'last_ok'
  | 'last_latency_ms'
> & { daily_counts: string };

export function publicMonitors(rows: readonly PublicMonitorRow[], now: number): PublicMonitor[] {
  const today = Math.floor(now / DAY);
  const dates = Array.from({ length: 90 }, (_, index) => {
    const day = today - 89 + index;
    return { day, slot: ((day % 90) + 90) % 90, label: utcDay(day * DAY) };
  });
  return rows.map((row) => {
    const counts: Record<string, [day: number, total: number, successful: number]> = JSON.parse(
      row.daily_counts,
    );
    let total = 0;
    let successful = 0;
    const days: DailyStat[] = dates.map(({ day, slot, label }, index) => {
      const cell = counts[slot];
      const matches = cell?.[0] === day;
      const dayTotal = matches ? cell[1] : 0;
      const daySuccessful = matches ? cell[2] : 0;
      if (index >= 60) {
        total += dayTotal;
        successful += daySuccessful;
      }
      return {
        day: label,
        total: dayTotal,
        successful: daySuccessful,
        uptime: dayTotal ? (daySuccessful / dayTotal) * 100 : null,
      };
    });
    return {
      id: row.id,
      name: row.name,
      groupId: row.group_id,
      type: row.type,
      status: currentStatus(row, now),
      intervalMinutes: row.interval_minutes,
      lastCheckedAt: row.last_checked_at,
      latencyMs: row.last_latency_ms,
      uptime30d: total ? (successful / total) * 100 : null,
      days,
    };
  });
}
