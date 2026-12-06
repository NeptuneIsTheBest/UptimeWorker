import { useI18n } from '../../i18n/I18nProvider';
import { useEffect, useRef, useState } from 'react';
import type { ProbeResult } from '../../../shared/monitors/types';
import { Empty } from '../../components/feedback';
import { number, formatTime } from '../../lib/format';

function timeTickHours(width: number) {
  if (width < 170) return [24];
  if (width < 300) return [0, 24];
  if (width < 500) return [0, 12, 24];
  return [0, 6, 12, 18, 24];
}

function groupChecks(checks: ProbeResult[], intervalMinutes: number) {
  const segments: ProbeResult[][] = [];
  const failures: ProbeResult[] = [];
  const maxGap = intervalMinutes * 120_000;
  let peakLatency = 0;
  for (const [index, check] of checks.entries()) {
    if (!check.ok) {
      failures.push(check);
      continue;
    }
    const previous = checks[index - 1];
    if (!previous?.ok || check.checkedAt - previous.checkedAt > maxGap) segments.push([]);
    segments[segments.length - 1].push(check);
    peakLatency = Math.max(peakLatency, check.latencyMs);
  }
  return { segments, failures, peakLatency };
}

export function ResponseChart({
  checks,
  windowStart,
  windowEnd,
  intervalMinutes,
}: {
  checks: ProbeResult[];
  windowStart: number;
  windowEnd: number;
  intervalMinutes: number;
}) {
  const { t, locale } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(960);
  const hasData = checks.length > 0;
  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [hasData]);
  if (!checks.length)
    return (
      <Empty title={t('monitor.noLatency')} icon="pulse">
        {t('monitor.noLatencyDescription')}
      </Empty>
    );
  const { segments, failures, peakLatency } = groupChecks(checks, intervalMinutes);
  const left = 48;
  const right = width - 18;
  const top = 18;
  const plotBottom = segments.length ? 180 : 0;
  const failureY = plotBottom + 22;
  const height = (failures.length ? failureY : plotBottom) + 30;
  const max = Math.max(100, Math.ceil(peakLatency / 100) * 100);
  const x = (time: number) => left + ((time - windowStart) / (windowEnd - windowStart)) * (right - left);
  const y = (ms: number) => plotBottom - (ms / max) * (plotBottom - top);
  return (
    <div className="chart-wrap" ref={container}>
      {!segments.length && <p>{t('monitor.allChecksFailed')}</p>}
      <svg
        className="response-chart"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={t('monitor.chartLabel')}
      >
        {segments.length > 0 &&
          [0, 0.25, 0.5, 0.75, 1].map((n) => (
            <g key={n}>
              <line
                x1={left}
                x2={right}
                y1={y(n * max)}
                y2={y(n * max)}
                stroke="var(--line)"
                strokeDasharray="3 5"
              />
              <text x={left - 12} y={y(n * max) + 4} textAnchor="end">
                {number(Math.round(n * max), locale)}
              </text>
            </g>
          ))}
        {segments.map((segment) => {
          const first = segment[0];
          if (segment.length === 1)
            return (
              <circle
                key={first.checkedAt}
                cx={x(first.checkedAt)}
                cy={y(first.latencyMs)}
                r="4"
                fill="var(--accent)"
              >
                <title>
                  {formatTime(first.checkedAt, false, locale)} · {t('monitor.checkSucceeded')}
                </title>
              </circle>
            );
          const path = segment
            .map((c, i) => `${i === 0 ? 'M' : 'L'} ${x(c.checkedAt)} ${y(c.latencyMs)}`)
            .join(' ');
          return (
            <path
              key={first.checkedAt}
              d={path}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          );
        })}
        {failures.length > 0 && (
          <g className="chart-failures" transform={`translate(0 ${failureY})`} dominantBaseline="central">
            <rect x={left} y={-8} width={right - left} height={16} rx={3} fill="var(--subtle)" />
            <text x={left - 12} textAnchor="end">
              {t('monitor.failed')}
            </text>
            {failures.map((check) => (
              <text
                className="chart-failure-mark"
                key={check.checkedAt}
                x={x(check.checkedAt)}
                textAnchor="middle"
              >
                <title>
                  {formatTime(check.checkedAt, false, locale)} · {t('monitor.checkFailed')}
                </title>
                ×
              </text>
            ))}
          </g>
        )}
        {timeTickHours(width).map((hours) => (
          <text
            key={hours}
            x={x(windowStart + hours * 3_600_000)}
            y={height - 4}
            textAnchor={hours === 0 ? 'start' : hours === 24 ? 'end' : 'middle'}
          >
            {hours === 24 ? t('time.now') : t('time.hoursAgo', { count: 24 - hours })}
          </text>
        ))}
      </svg>
    </div>
  );
}
