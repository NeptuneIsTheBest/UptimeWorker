import type { Locator } from '@playwright/test';
import type { ProbeResult } from '../../../src/shared/monitors/types';
import type { HistoryResponse } from '../../../src/shared/status/types';
import { test, expect } from '../support/fixtures';
import { selectLanguage } from '../support/preferences';
import { sampleMonitor } from '../support/status-data';

async function expectTimeTicks(chart: Locator, expected: readonly string[]) {
  const ticks = chart.locator(':scope > text');
  await expect(ticks).toHaveText([...expected]);
  const fit = await ticks.evaluateAll(async (labels: SVGTextElement[]) => {
    await document.fonts.ready;
    const svg = labels[0].ownerSVGElement!.getBoundingClientRect();
    const boxes = labels.map((label) => label.getBoundingClientRect());
    return boxes.every(
      (box, i) =>
        box.left >= (i === 0 ? svg.left : boxes[i - 1].right) &&
        box.right <= svg.right &&
        box.top >= svg.top &&
        box.bottom <= svg.bottom,
    );
  });
  expect(fit, `Time labels must fit without overlapping: ${expected.join(', ')}`).toBe(true);
}

test('service details render a full day of minute history on desktop and mobile', async ({ page }) => {
  const now = Date.now();
  await page.clock.setFixedTime(new Date(now));
  const checks = Array.from({ length: 1441 }, (_, i) => ({
    checkedAt: now - (1440 - i) * 60_000,
    ok: i !== 1433,
    latencyMs: i === 1433 ? 10_000 : 100 + Math.round(Math.sin(i / 9) * 24) + (i % 7),
    httpStatus: i === 1433 ? 503 : 200,
    errorCode: i === 1433 ? 'unexpected_status' : null,
  }));
  await page.route('**/api/monitors/sample-0/history', (route) =>
    route.fulfill({
      json: {
        siteName: 'UptimeWorker',
        monitor: { ...sampleMonitor(0), intervalMinutes: 1 },
        pageRefreshSeconds: 30,
        generatedAt: now,
        checks,
        events: [],
      },
    }),
  );
  await page.goto('/monitors/sample-0');
  await expect(page.getByRole('img', { name: /最近 24 小时响应时间/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: '历史事件', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '最近检测', exact: true })).toHaveCount(0);
  const chart = page.locator('svg.response-chart');
  const container = page.locator('.chart-wrap');
  const segmentLengths = () =>
    chart
      .locator('path')
      .evaluateAll((paths) => paths.map((path) => path.getAttribute('d')!.match(/[ML] /g)!.length));
  await expect(chart.locator('line + text')).toHaveText(['0', '50', '100', '150', '200']);
  const mark = chart.locator('.chart-failure-mark');
  await expect(mark).toContainText('×');
  for (const [locale, allTicks] of Object.entries({
    'zh-CN': ['24 小时前', '18 小时前', '12 小时前', '6 小时前', '现在'],
    en: ['24 hours ago', '18 hours ago', '12 hours ago', '6 hours ago', 'Now'],
  })) {
    await selectLanguage(page, locale);
    await expect(mark.locator('title')).toHaveText(
      locale === 'en' ? /^\d\d:\d\d:\d\d · Check failed$/ : /^\d\d:\d\d:\d\d · 检测失败$/,
    );
    const [start, , middle, , end] = allTicks;
    const endpoints = [start, end];
    const withMiddle = [start, middle, end];
    for (const [width, expected] of [
      [320, endpoints],
      [390, withMiddle],
      [768, allTicks],
      [1024, allTicks],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(() =>
          chart.evaluate((el: SVGSVGElement) =>
            Math.abs(el.viewBox.baseVal.width - el.getBoundingClientRect().width),
          ),
        )
        .toBeLessThan(1);
      await expectTimeTicks(chart, expected);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await segmentLengths()).toEqual([1433, 7]);
    }
    for (const [width, expected] of [
      [160, [end]],
      [170, endpoints],
      [300, withMiddle],
      [500, allTicks],
    ] as const) {
      await container.evaluate((el, width) => (el.style.width = `${width}px`), width);
      await expectTimeTicks(chart, expected);
    }
    await container.evaluate((el) => el.style.removeProperty('width'));
  }
});

test('expires checks from the rolling 24-hour window with auto-refresh disabled', async ({ page }) => {
  const now = Date.UTC(2026, 9, 28, 2);
  await page.clock.install({ time: new Date(now - 1_000) });
  await page.clock.pauseAt(new Date(now));
  const since = now - 86_400_000;
  const failedAt = since + 60_000;
  let historyRequests = 0;
  await page.route('**/api/monitors/sample-0/history', (route) => {
    historyRequests++;
    return route.fulfill({
      json: {
        siteName: 'UptimeWorker',
        monitor: { ...sampleMonitor(0, 'stale'), intervalMinutes: 1, lastCheckedAt: failedAt },
        pageRefreshSeconds: 0,
        generatedAt: now,
        checks: [
          { checkedAt: since, ok: true, latencyMs: 42, httpStatus: 200, errorCode: null },
          { checkedAt: failedAt, ok: false, latencyMs: 10_000, httpStatus: null, errorCode: 'timeout' },
        ],
        events: [],
      } satisfies HistoryResponse,
    });
  });

  await page.goto('/monitors/sample-0');
  const count = page
    .locator('.detail-metrics > div')
    .filter({ hasText: '24 小时检测次数' })
    .locator('strong');
  const period = page.locator('.panel-heading .muted');
  const chart = page.locator('svg.response-chart');
  const allFailed = page.getByText('最近 24 小时内的检测均失败');
  await expect(count).toHaveText('2');
  await expect(period).toHaveText('最近 24 小时 · 毫秒');
  await expect(chart.locator('circle')).toHaveCount(1);
  await expect(allFailed).toHaveCount(0);
  const initialRequests = historyRequests;

  await page.clock.fastForward(60_000);
  await expect(count).toHaveText('1');
  await expect(period).toHaveText('最近 24 小时');
  await expect(chart.locator('circle')).toHaveCount(0);
  await expect(chart.locator('.chart-failure-mark')).toHaveCount(1);
  await expect(allFailed).toBeVisible();

  await page.clock.fastForward(15_000);
  await expect(count).toHaveText('0');
  await expect(period).toHaveText('最近 24 小时');
  await expect(page.getByRole('heading', { name: '还没有响应时间数据' })).toBeVisible();
  await expect(allFailed).toHaveCount(0);
  await expect(chart).toHaveCount(0);
  expect(historyRequests).toBe(initialRequests);
});

test('distinguishes waiting, failed checks, isolated successes and zero latency on refresh', async ({
  page,
}) => {
  const start = Date.UTC(2026, 9, 28, 2);
  await page.clock.install({ time: new Date(start) });
  let checkedAt = start + 1_000;
  await page.clock.pauseAt(new Date(checkedAt));
  await page.setViewportSize({ width: 320, height: 844 });
  const monitor = sampleMonitor(0);
  const checks: ProbeResult[] = [];
  await page.route('**/api/monitors/sample-0/history', (route) => {
    const last = checks.at(-1);
    return route.fulfill({
      json: {
        siteName: 'UptimeWorker',
        events: [],
        checks,
        pageRefreshSeconds: 0,
        generatedAt: checkedAt,
        monitor: {
          ...monitor,
          status: last ? (last.ok ? 'up' : 'down') : 'unknown',
          lastCheckedAt: last?.checkedAt ?? null,
          latencyMs: last?.latencyMs ?? null,
        },
      } satisfies HistoryResponse,
    });
  });
  async function record(ok: boolean, latencyMs: number, afterMs = 60_000) {
    await page.clock.fastForward(afterMs);
    checkedAt += afterMs;
    checks.push({ checkedAt, ok, latencyMs, httpStatus: ok ? 200 : null, errorCode: ok ? null : 'timeout' });
    await page.getByRole('button', { name: '立即刷新' }).click();
  }
  await page.goto('/monitors/sample-0');
  const current = page.locator('.detail-metrics strong').first();
  const chart = page.locator('.response-chart');
  await expect(current).toHaveText('—');
  await expect(page.getByText('等待检测结果。')).toBeVisible();
  await expect(chart).toHaveCount(0);

  await record(false, 10_000, 1_000);
  await expect(current).toHaveText('失败');
  await expect(page.getByText('最近 24 小时内的检测均失败')).toBeVisible();
  await expect(chart.locator('line, path, circle')).toHaveCount(0);
  await expect(chart.locator('.chart-failure-mark')).toHaveCount(1);
  await expect(page.getByText('最近 24 小时 · 毫秒')).toHaveCount(0);

  await record(true, 42);
  await expect(current).toHaveText('42 ms');
  await record(false, 10_000);
  await expect(current).toHaveText('失败');
  await record(true, 55);
  await expect(current).toHaveText('55 ms');
  await expect(chart.locator('.chart-failure-mark')).toHaveCount(2);
  await expect(chart.locator('circle')).toHaveCount(2);
  await expect(chart.locator('path')).toHaveCount(0);
  await expect(chart.locator('line + text')).toHaveText(['0', '25', '50', '75', '100']);

  await record(true, 0, 11 * 60_000);
  await expect(current).toHaveText('0 ms');
  await expect(chart.locator('circle')).toHaveCount(3);
  await expect(chart.locator('path')).toHaveCount(0);
  await record(true, 20, 10 * 60_000);
  await expect(chart.locator('path')).toHaveCount(1);
  await expect(chart.locator('circle')).toHaveCount(2);
});
