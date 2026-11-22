import type { Locator } from '@playwright/test';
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
  const checks = Array.from({ length: 1441 }, (_, i) => ({
    checkedAt: now - (1440 - i) * 60_000,
    ok: i !== 1433,
    latencyMs: i === 1433 ? 240 : 100 + Math.round(Math.sin(i / 9) * 24) + (i % 7),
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
  const chartPath = await page.locator('.response-chart path').getAttribute('d');
  expect(chartPath?.match(/[ML] /g)).toHaveLength(1441);
  await expect(page.getByRole('heading', { name: '历史事件', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '最近检测', exact: true })).toHaveCount(0);
  const chart = page.locator('svg.response-chart');
  const container = page.locator('.chart-wrap');
  for (const [locale, allTicks] of Object.entries({
    'zh-CN': ['24 小时前', '18 小时前', '12 小时前', '6 小时前', '现在'],
    en: ['24 hours ago', '18 hours ago', '12 hours ago', '6 hours ago', 'Now'],
  })) {
    await selectLanguage(page, locale);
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
      expect((await chart.locator('path').getAttribute('d'))?.match(/[ML] /g)).toHaveLength(checks.length);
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
