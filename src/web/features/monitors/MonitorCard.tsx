import { useI18n } from '../../i18n/I18nProvider';
import type { MonitorStatus, PublicMonitor } from '../../../shared/monitors/types';
import { memo } from 'react';
import { HistoryBars } from './HistoryBars';
import { Icon } from '../../components/Icon';
import { CurrentLatency, StatusBadge } from './status';
import { percent } from '../../lib/format';

export const MonitorCard = memo(function MonitorCard({
  monitor,
  status,
}: {
  monitor: PublicMonitor;
  status: MonitorStatus;
}) {
  const { t, locale } = useI18n();
  return (
    <article className="monitor-card">
      <div className="monitor-title-group">
        <span className="service-icon">
          <Icon name={monitor.type === 'http' ? 'globe' : 'server'} size={21} />
        </span>
        <div>
          <a className="monitor-name" href={`/monitors/${monitor.id}`}>
            {monitor.name}
          </a>
          <div className="monitor-meta">
            <span className="protocol">{monitor.type === 'http' ? 'HTTP' : 'TCP'}</span>
          </div>
        </div>
      </div>
      <HistoryBars days={monitor.days} compact />
      <div className="inline-metric monitor-latency">
        <CurrentLatency status={status} latencyMs={monitor.latencyMs} />
        <span>{t('monitor.latency')}</span>
      </div>
      <div className="inline-metric monitor-uptime">
        <strong>{percent(monitor.uptime30d, locale)}</strong>
        <span>{t('monitor.uptime')}</span>
      </div>
      <StatusBadge status={status} />
    </article>
  );
});
