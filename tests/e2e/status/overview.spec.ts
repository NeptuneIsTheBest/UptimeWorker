import { test, expect } from '../support/fixtures';
import type { StatusResponse } from '../../../src/shared/status/types';
import { sampleMonitor } from '../support/status-data';
import { bounds } from '../support/layout';
import { selectLanguage } from '../support/preferences';

test('current latency follows the effective check status on refresh', async ({ page }) => {
  const current = { ...sampleMonitor(0), latencyMs: 42 };
  const monitors = [
    current,
    sampleMonitor(1, 'unknown'),
    sampleMonitor(2, 'paused'),
    { ...sampleMonitor(3, 'down'), lastCheckedAt: Date.now() - 1_200_000 },
  ];
  await page.route('**/api/status', (route) =>
    route.fulfill({
      json: {
        siteName: 'UptimeWorker',
        groups: [],
        ungrouped: { id: '__ungrouped__', sortOrder: 0 },
        events: [],
        pageRefreshSeconds: 0,
        generatedAt: Date.now(),
        monitors,
      } satisfies StatusResponse,
    }),
  );
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/');
  const values = page.locator('.monitor-latency strong');
  await expect(values).toHaveText(['42 ms', '—', '—', '—']);
  current.status = 'down';
  current.latencyMs = 10_000;
  await page.getByRole('button', { name: '立即刷新' }).click();
  await expect(values.first()).toHaveText('失败');
  await expect(page.locator('.stat-card').last().locator('.stat-value')).toHaveText('—');
  await selectLanguage(page, 'en');
  await expect(values.first()).toHaveText('Failed');
  current.status = 'up';
  current.latencyMs = 55;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(values.first()).toHaveText('55 ms');
});

test('public overview is responsive, filterable and makes stale results explicit', async ({ page }) => {
  const monitors = Array.from({ length: 4 }, (_, i) => sampleMonitor(i));
  const data: StatusResponse = {
    siteName: 'UptimeWorker',
    groups: [],
    ungrouped: { id: '__ungrouped__', sortOrder: 0 },
    events: [],
    pageRefreshSeconds: 30,
    generatedAt: Date.now(),
    monitors,
  };
  await page.route('**/api/status', (route) => route.fulfill({ json: data }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '全部服务正常' })).toBeVisible();
  await expect(page.getByRole('region', { name: '进行中与计划事件', exact: true })).toHaveCount(0);
  await expect(page.getByText('暂无历史事件', { exact: true })).toBeVisible();
  await expect(page.locator('.monitor-card')).toHaveCount(4);
  await page.getByLabel('搜索服务').fill('数据库');
  await expect(page.locator('.monitor-card')).toHaveCount(1);
  await page.getByLabel('搜索服务').fill('');
  await page.getByLabel('搜索服务').blur();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('banner')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  data.monitors[0] = sampleMonitor(0, 'stale');
  data.monitors[1] = { ...sampleMonitor(1), lastCheckedAt: Date.now() - 1_200_000 };
  await page.reload();
  await expect(page.getByRole('heading', { name: '部分服务需要关注' })).toBeVisible();
  await page.getByLabel('按状态筛选').selectOption('stale');
  await expect(page.locator('.monitor-card')).toHaveCount(2);
});
test('long group filters fit while all 90 days stay visible across layout changes', async ({ page }) => {
  const group = { id: 'regional', name: 'W'.repeat(80), sortOrder: 0 };
  const monitor = { ...sampleMonitor(0), groupId: group.id, name: 'ApiGateway'.repeat(8) };
  await page.route('**/api/status', (route) =>
    route.fulfill({
      json: {
        siteName: 'UptimeWorker',
        monitors: [monitor, sampleMonitor(1)],
        groups: [group],
        ungrouped: { id: '__ungrouped__', sortOrder: 1 },
        events: [],
        generatedAt: Date.now(),
        pageRefreshSeconds: 0,
      } satisfies StatusResponse,
    }),
  );
  await page.goto('/');
  const groupFilter = page.getByLabel('按分组筛选');
  await groupFilter.selectOption({ label: group.name });
  const search = page.getByLabel('搜索服务');
  await search.fill('Gateway');
  const card = page.locator('.monitor-card');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.history-bar')).toHaveCount(90);
  await page.evaluate(() => document.fonts.ready);

  for (const width of [320, 390, 760, 761, 768, 1000, 1001, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(groupFilter).toHaveValue(group.id);
    await expect(search).toHaveValue('Gateway');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const [brand, overview, footer] = await Promise.all(
      ['.brand', '.status-overview', '.site-footer'].map((selector) => bounds(page.locator(selector))),
    );
    const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(brand.left).toBeCloseTo(overview.left, 1);
    expect(footer.left).toBeCloseTo(overview.left, 1);
    expect(clientWidth - overview.right).toBeCloseTo(overview.left, 1);
    if (width === 1440) expect(overview.width).toBe(1240);

    const [service, history, latency, uptime, status] = await Promise.all(
      ['.monitor-title-group', '.history-bars', '.monitor-latency', '.monitor-uptime', '.status-badge'].map(
        (selector) => bounds(card.locator(selector)),
      ),
    );
    const row =
      width <= 760
        ? [service, status]
        : width <= 1000
          ? [service, latency, uptime, status]
          : [service, history, latency, uptime, status];
    expect(Math.min(...row.map((box) => box.bottom))).toBeGreaterThan(Math.max(...row.map((box) => box.top)));
    for (let i = 1; i < row.length; i++) expect(row[i].left).toBeGreaterThanOrEqual(row[i - 1].right);
    if (width <= 760) expect(Math.min(latency.top, uptime.top)).toBeGreaterThanOrEqual(service.bottom);
    if (width <= 1000) {
      expect(history.top).toBeGreaterThanOrEqual(
        Math.max(service.bottom, latency.bottom, uptime.bottom, status.bottom),
      );
      expect(history.left).toBeCloseTo(service.left, 1);
      expect(history.right).toBeCloseTo(status.right, 1);
      await expect(card.locator('.history-labels')).toBeVisible();
    } else {
      const heading = await bounds(page.locator('.monitor-columns span').nth(1));
      expect(history.left).toBeCloseTo(heading.left, 1);
      expect(history.width).toBeCloseTo(heading.width, 1);
      expect(history.width).toBeGreaterThanOrEqual(270);
      expect((await bounds(card.locator('.history-bar').first())).width).toBeGreaterThanOrEqual(2);
    }
  }
});

test('public API errors offer recovery', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/status', (route) =>
    route.fulfill({ status: 503, json: { code: 'service_unavailable' } }),
  );
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('服务暂时不可用，请稍后重试。');
  await expect(page.getByRole('heading', { name: '状态暂时不可用' })).toBeVisible();
  await expect(page.getByRole('button', { name: '重试' })).toBeVisible();
});
