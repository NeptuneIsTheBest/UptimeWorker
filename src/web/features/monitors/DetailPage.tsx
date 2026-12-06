import { useI18n } from '../../i18n/I18nProvider';
import type { HistoryResponse } from '../../../shared/status/types';
import { useRemote } from '../../hooks/useRemote';
import { usePageScroll } from '../../hooks/usePageState';
import { EventList } from '../events/EventList';
import { RefreshStatus } from '../../components/RefreshStatus';
import { ErrorNotice, Loading } from '../../components/feedback';
import { HistoryBars, Legend } from './HistoryBars';
import { Icon } from '../../components/Icon';
import { Layout } from '../../app/Layout';
import { ResponseChart } from './ResponseChart';
import { CurrentLatency, StatusBadge, effectiveStatus } from './status';
import { number, formatTime, percent } from '../../lib/format';
import { useNow } from '../../hooks/useNow';

export function DetailPage({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const remote = useRemote<HistoryResponse>(`/api/monitors/${encodeURIComponent(id)}/history`);
  const { data, error, loading, refresh } = remote;
  usePageScroll(Boolean(data) && !loading);
  const now = useNow();
  // A refresh can deliver new checks between ticks of the page clock.
  const windowEnd = Math.max(now, remote.lastRefreshedAt ?? now);
  const windowStart = windowEnd - 86_400_000;
  const windowChecks =
    data?.checks.filter(({ checkedAt }) => checkedAt >= windowStart && checkedAt <= windowEnd) ?? [];
  const status = data ? effectiveStatus(data.monitor, now) : 'unknown';
  return (
    <Layout siteName={data?.siteName}>
      <a className="back-link" href="/">
        <Icon name="back" size={17} />
        {t('nav.back')}
      </a>
      {!data && <RefreshStatus {...remote} />}
      {error && <ErrorNotice message={error} retry={refresh} />}
      {loading ? (
        <Loading />
      ) : (
        data && (
          <>
            <div className="detail-heading">
              <div>
                <h1>{data.monitor.name}</h1>
                <p className="muted">
                  {t('monitor.detailSchedule', {
                    count: data.monitor.intervalMinutes,
                    time: formatTime(data.monitor.lastCheckedAt, true, locale),
                  })}
                </p>
              </div>
              <StatusBadge status={status} />
            </div>
            <RefreshStatus {...remote} />
            <EventList events={data.events} variant="open" compact />
            <div className="detail-metrics">
              <div>
                <span>{t('monitor.currentLatency')}</span>
                <CurrentLatency status={status} latencyMs={data.monitor.latencyMs} />
              </div>
              <div>
                <span>{t('monitor.uptime')}</span>
                <strong>{percent(data.monitor.uptime30d, locale)}</strong>
              </div>
              <div>
                <span>{t('monitor.checkCount')}</span>
                <strong>{number(windowChecks.length, locale)}</strong>
              </div>
            </div>
            <section className="panel">
              <div className="panel-heading">
                <h2>{t('monitor.latency')}</h2>
                <span className="muted">
                  {t(windowChecks.some((check) => check.ok) ? 'monitor.chartPeriod' : 'time.last24Hours')}
                </span>
              </div>
              <ResponseChart
                checks={windowChecks}
                windowStart={windowStart}
                windowEnd={windowEnd}
                intervalMinutes={data.monitor.intervalMinutes}
              />
            </section>
            <section className="panel">
              <div className="panel-heading">
                <h2>{t('monitor.history')}</h2>
              </div>
              <HistoryBars days={data.monitor.days} />
              <div className="list-footnote">
                <Legend />
                <span>{t('history.daily')}</span>
              </div>
            </section>
            <EventList events={data.events} variant="history" />
          </>
        )
      )}
    </Layout>
  );
}
