import { useI18n } from '../../i18n/I18nProvider';
import { latency } from '../../lib/format';
import { STATUS_LABELS } from './labels';
import type { MonitorStatus, PublicMonitor } from '../../../shared/monitors/types';

export function effectiveStatus(
  monitor: Pick<PublicMonitor, 'status' | 'lastCheckedAt' | 'intervalMinutes'>,
  now: number,
): MonitorStatus {
  return ['up', 'down'].includes(monitor.status) &&
    monitor.lastCheckedAt !== null &&
    now - monitor.lastCheckedAt > monitor.intervalMinutes * 120_000
    ? 'stale'
    : monitor.status;
}
export function StatusBadge({ status }: { status: MonitorStatus }) {
  const { t } = useI18n();
  return (
    <span className={`status-badge ${status}`}>
      <span className="status-dot" />
      {t(STATUS_LABELS[status])}
    </span>
  );
}

export function CurrentLatency({ status, latencyMs }: Pick<PublicMonitor, 'status' | 'latencyMs'>) {
  const { t, locale } = useI18n();
  if (status === 'down') return <strong className="latency-failed">{t('monitor.failed')}</strong>;
  return <strong>{latency(status === 'up' ? latencyMs : null, locale)}</strong>;
}
