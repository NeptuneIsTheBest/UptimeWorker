import { createMonitor, expect, test } from '../support/fixtures';
import { bounds } from '../support/layout';
import type { ProbeResult } from '../../../src/shared/monitors/types';

test('admin can create HTTP and TCP monitors, edit, pause, test, and delete', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '暂无监控' })).toBeVisible();
  await expect(page.getByTitle('本地开发身份')).toBeVisible();
  await page.getByRole('tab', { name: '事件', exact: true }).click();
  await expect(page.getByRole('button', { name: '新增监控', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '发布事件', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '监控', exact: true }).click();
  await page.getByRole('button', { name: '新增监控', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '新增监控' });
  await expect(dialog.getByLabel('检测间隔')).toHaveValue('1');
  await dialog.getByLabel('服务名称').fill('E2E 官网');
  await dialog.getByLabel('检测地址').fill('https://example.com/health');
  await dialog.getByRole('button', { name: '保存监控' }).click();
  await expect(page.getByRole('heading', { name: 'E2E 官网', exact: true })).toBeVisible();
  await expect(page.locator('.admin-card').filter({ hasText: 'E2E 官网' })).toContainText('每 1 分钟');
  await page.getByRole('button', { name: '新增监控', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '新增监控' });
  await dialog.getByRole('button', { name: /TCP Port/ }).click();
  await expect(dialog.getByLabel('检测间隔')).toHaveValue('1');
  await dialog.getByLabel('服务名称').fill('E2E 数据库');
  await dialog.getByLabel('主机地址').fill('db.example.com');
  await dialog.getByLabel('端口', { exact: true }).fill('5432');
  await dialog.getByRole('button', { name: '保存监控' }).click();
  await expect(page.getByRole('heading', { name: 'E2E 数据库', exact: true })).toBeVisible();
  await expect(page.locator('.admin-card').filter({ hasText: 'E2E 数据库' })).toContainText('每 1 分钟');
  await page.getByRole('button', { name: '编辑 E2E 数据库', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '编辑监控' });
  await dialog.getByLabel('检测间隔').fill('2');
  await dialog.getByRole('button', { name: '保存监控' }).click();
  await expect(page.locator('.admin-card').filter({ hasText: 'E2E 数据库' })).toContainText('每 2 分钟');
  await page.getByRole('button', { name: '编辑 E2E 数据库', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('检测间隔')).toHaveValue('2');
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '编辑 E2E 官网', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '编辑监控' });
  await dialog.getByLabel('服务名称').fill('E2E API');
  await dialog.getByLabel('检测间隔').fill('7');
  await dialog.getByRole('button', { name: '保存监控' }).click();
  await expect(page.getByRole('heading', { name: 'E2E API', exact: true })).toBeVisible();
  await expect(page.locator('.admin-card').filter({ hasText: 'E2E API' })).toContainText('每 7 分钟');
  await page.getByRole('button', { name: '编辑 E2E API', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('检测间隔')).toHaveValue('7');
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '暂停 E2E API', exact: true }).click();
  await expect(page.getByRole('button', { name: '恢复 E2E API', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '恢复 E2E API', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停 E2E API', exact: true })).toBeVisible();
  const result: ProbeResult = {
    checkedAt: Date.now(),
    ok: true,
    latencyMs: 42,
    httpStatus: 200,
    errorCode: null,
  };
  await page.route('**/api/admin/monitors/*/test', (route) => route.fulfill({ json: result }));
  const testConnection = page
    .locator('.admin-card')
    .filter({ hasText: 'E2E API' })
    .getByRole('button', { name: '测试连接' });
  const notice = page.getByRole('status');
  await testConnection.click();
  await expect(notice).toHaveText('E2E API：连接成功，42 ms。本次测试不计入历史统计。');
  Object.assign(result, { ok: false, latencyMs: 10_000, httpStatus: null, errorCode: 'timeout' });
  await testConnection.click();
  await expect(notice).toHaveText('E2E API检测失败（检测超时）');
  result.errorCode = null;
  await testConnection.click();
  await expect(notice).toHaveText('E2E API检测失败');
  Object.assign(result, { ok: true, latencyMs: 55, httpStatus: 200 });
  await testConnection.click();
  await expect(notice).toHaveText('E2E API：连接成功，55 ms。本次测试不计入历史统计。');
  await page.getByRole('link', { name: '状态概览', exact: true }).click();
  await expect(page.getByRole('link', { name: 'E2E API' })).toBeVisible();
  await expect(page.locator('.monitor-card').filter({ hasText: 'E2E API' })).toContainText('等待检测');
  await page.getByRole('link', { name: 'E2E API' }).click();
  await expect(page.getByText('暂无历史事件', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '进行中与计划事件', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: '监控管理', exact: true }).click();
  for (const name of ['E2E API', 'E2E 数据库']) {
    await page.getByRole('button', { name: `删除 ${name}`, exact: true }).click();
    await page.getByRole('dialog', { name: '删除监控' }).getByRole('button', { name: '确认删除' }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toHaveCount(0);
  }
});

test.describe('English monitor management', () => {
  test.use({ locale: 'en-US' });

  test('keeps monitor action buttons separate on narrow cards', async ({ page, request }) => {
    await createMonitor(request, { name: 'Gateway' });
    await page.goto('/admin');
    const card = page.locator('.admin-card');
    const actions = card.locator('.admin-actions');
    const sortControls = actions.locator('.sort-controls');
    const connectionButton = actions.getByRole('button', { name: 'Test connection', exact: true });
    const iconButtons = ['Pause Gateway', 'Edit Gateway', 'Delete Gateway'].map((name) =>
      actions.getByRole('button', { name, exact: true }),
    );
    await expect(connectionButton).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    const layouts = [
      // Match the space left by a classic scrollbar even on systems with overlay scrollbars.
      { viewportWidth: 320, cardWidth: 239, wraps: true },
      { viewportWidth: 390, wraps: false },
      { viewportWidth: 390, cardWidth: 256, largeText: true, wraps: true },
      { viewportWidth: 390, cardWidth: 300, wraps: false },
      { viewportWidth: 390, cardWidth: 300, largeText: true, wraps: true },
      { viewportWidth: 440, cardWidth: 360, largeText: true, wraps: false },
    ];
    for (const { viewportWidth, cardWidth, largeText, wraps } of layouts) {
      const size = cardWidth ? `${cardWidth}px card` : `${viewportWidth}px viewport`;
      await test.step(`${size} with ${largeText ? '20px' : 'default'} button text`, async () => {
        await page.setViewportSize({ width: viewportWidth, height: 844 });
        await card.evaluate((el, width) => {
          el.style.boxSizing = width ? 'content-box' : '';
          el.style.inlineSize = width ? `${width}px` : '';
        }, cardWidth);
        // Reproduce the wider label that Chromium's minimum font size produces.
        await connectionButton.evaluate((el, enlarged) => {
          el.style.fontSize = enlarged ? '20px' : '';
        }, largeText);

        const [area, sort, connection, ...icons] = await Promise.all(
          [actions, sortControls, connectionButton, ...iconButtons].map(bounds),
        );
        if (cardWidth) expect(area.width).toBe(cardWidth);
        expect(sort.bottom).toBeLessThanOrEqual(connection.top);
        for (const box of [connection, ...icons]) {
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.bottom - box.top).toBeGreaterThanOrEqual(44);
          expect(box.left).toBeGreaterThanOrEqual(area.left);
          expect(box.right).toBeLessThanOrEqual(area.right);
          expect(box.top).toBeGreaterThanOrEqual(area.top);
          expect(box.bottom).toBeLessThanOrEqual(area.bottom);
        }
        if (wraps) {
          expect(connection.bottom).toBeLessThanOrEqual(Math.min(...icons.map((box) => box.top)));
        }
        const row = wraps ? icons : [connection, ...icons];
        expect(Math.max(...row.map((box) => box.top))).toBeLessThan(
          Math.min(...row.map((box) => box.bottom)),
        );
        for (let i = 1; i < row.length; i++) {
          expect(row[i].left).toBeGreaterThanOrEqual(row[i - 1].right);
        }
      });
    }
  });
});
