import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatError } from '../../../src/shared/error-messages';
import { ValidationError } from '../../../src/shared/errors';
import { parseGroup } from '../../../src/shared/groups/validation';
import { api } from '../../../src/web/lib/api';
import { elapsedTime, formatTime, latency, number, percent } from '../../../src/web/lib/format';
import {
  displayMessage,
  errorMessage,
  LOCALE_STORAGE_KEY,
  message,
  readLocale,
  readLocalePreference,
  resolveLocale,
  translate,
} from '../../../src/web/i18n/core';
import {
  eventTime,
  localizedEntryBody,
  localizedEventTitle,
  relativeEventTime,
} from '../../../src/web/features/events/presentation';

afterEach(() => vi.unstubAllGlobals());

describe('language selection and presentation', () => {
  it.each([
    ['en', ['zh-CN'], 'en'],
    ['zh-CN', ['en-US'], 'zh-CN'],
    ['system', ['zh-TW', 'en-US'], 'zh-CN'],
    ['system', ['ZH-Hans'], 'zh-CN'],
    ['system', ['en-GB', 'zh-CN'], 'en'],
    ['system', ['fr-FR', 'zh-CN'], 'en'],
    ['system', [], 'en'],
    [null, ['zh-TW', 'en-US'], 'zh-CN'],
    [null, ['en-GB', 'zh-CN'], 'en'],
    ['invalid', ['zh-Hans'], 'zh-CN'],
    [null, ['fr-FR'], 'en'],
    [null, [], 'en'],
  ])('resolves stored %s and browser %j to %s', (saved, languages, expected) => {
    expect(resolveLocale(saved, languages as string[])).toBe(expected);
  });
  it.each([
    ['en', 'en'],
    ['zh-CN', 'zh-CN'],
    ['system', 'system'],
    [null, 'system'],
    ['invalid', 'system'],
  ])(
    'reads stored %s as preference %s without replacing it with the resolved language',
    (saved, expected) => {
      const getItem = vi.fn().mockReturnValue(saved);
      vi.stubGlobal('localStorage', { getItem });
      vi.stubGlobal('navigator', { languages: ['zh-CN'] });
      expect(readLocalePreference()).toBe(expected);
      expect(getItem).toHaveBeenCalledWith(LOCALE_STORAGE_KEY);
      expect(readLocale()).toBe(expected === 'en' ? 'en' : 'zh-CN');
    },
  );
  it('uses the browser preference when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('Storage disabled');
      },
    });
    vi.stubGlobal('navigator', { languages: ['zh-CN'], language: 'en' });
    expect(readLocalePreference()).toBe('system');
    expect(readLocale()).toBe('zh-CN');
    expect(readLocale('en')).toBe('en');
    vi.stubGlobal('navigator', { languages: [], language: 'en-GB' });
    expect(readLocale()).toBe('en');
  });
  it('falls back to English when browser language information is unavailable', () => {
    vi.stubGlobal('navigator', undefined);
    expect(readLocale('system')).toBe('en');
    expect(readLocale('zh-CN')).toBe('zh-CN');
  });
  it('re-renders stored messages and nested probe reasons, including singular and plural counts', () => {
    const notice = message('monitor.testFailedWithReason', {
      name: 'API 节点',
      reason: message('probe.timeout'),
    });
    expect(displayMessage(notice, 'zh-CN')).toBe('API 节点检测失败（检测超时）');
    expect(displayMessage(notice, 'en')).toBe('Connection test failed for API 节点. Check timed out.');
    expect(translate('en', 'monitor.interval', { count: 1 })).toBe('Every 1 minute');
    expect(translate('en', 'monitor.interval', { count: 2 })).toBe('Every 2 minutes');
    expect(translate('en', 'status.pausedCount', { count: 0 })).toBe('0 paused monitors');
    expect(translate('zh-CN', 'monitor.interval', { count: 2 })).toBe('每 2 分钟');
  });
  it('formats time and numbers with the selected language', () => {
    expect(elapsedTime(61_000, 'en')).toBe('1 minute 1 second');
    expect(elapsedTime(61_000, 'zh-CN')).toBe('1 分 1 秒');
    expect(elapsedTime(-1000, 'en')).toBe('0 seconds');
    expect(relativeEventTime(0, 120_000, 'en')).toBe('2 minutes ago');
    expect(relativeEventTime(0, 120_000, 'zh-CN')).toBe('2分钟前');
    expect(relativeEventTime(2000, 1000, 'en')).toBe('Just now');
    const at = Date.UTC(2026, 9, 29, 12);
    expect(eventTime(at, 'en')).not.toBe(eventTime(at, 'zh-CN'));
    expect(latency(12345, 'en')).toBe('12,345 ms');
    expect(percent(99.5, 'en')).toBe('99.50%');
    expect(percent(null, 'en')).toBe('—');
  });
  it('keeps cached number precision, percent styles and date formats separate across languages', () => {
    for (const locale of ['en', 'zh-CN', 'en'] as const) {
      expect(number(12.3456, locale, 2)).toBe('12.35');
      expect(percent(12.3456, locale)).toBe('12.35%');
      expect(number(12.3456, locale)).toBe('12.346');
      expect(number(12.3456, locale, 4)).toBe('12.3456');
      const time = Date.UTC(2026, 9, 29, 12, 34, 56);
      expect(formatTime(time, true, locale)).not.toBe(formatTime(time, false, locale));
      expect(formatTime(time, false, locale)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    }
  });
  it('translates automatic stages and preserves the published name and manual content', () => {
    const event = { source: 'automatic' as const, title: '旧名称 服务异常', monitors: [{ name: '新名称' }] };
    expect(localizedEventTitle(event, 'en')).toBe('旧名称 service outage');
    expect(localizedEventTitle({ ...event, source: 'manual' }, 'en')).toBe(event.title);
    for (const [title, body, english] of [
      [
        'Investigating',
        '检测持续失败，恢复后将自动更新。',
        'Checks are failing. This event will update on recovery.',
      ],
      ['Resolved', '检测已恢复正常。', 'Checks have returned to normal.'],
      ['Stopped', '节点已删除，已停止跟踪。', 'The monitor was deleted. Tracking has stopped.'],
    ] as const) {
      for (const locale of ['en', 'zh-CN'] as const) {
        expect(localizedEntryBody({ source: 'automatic', title, body }, locale)).toBe(
          locale === 'en' ? english : body,
        );
        expect(localizedEntryBody({ source: 'manual', title: 'Updated', body }, locale)).toBe(body);
      }
    }
  });
});

describe('localized errors', () => {
  it('localizes shared validation codes and parameters', () => {
    let error: unknown;
    try {
      parseGroup({ name: '' });
    } catch (value) {
      error = value;
    }
    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({
      code: 'text_length',
      params: { field: 'group_name', max: 80 },
      message: '分组名称需为 1–80 个字符',
    });
    const notice = errorMessage(error, 'error.save');
    expect(displayMessage(notice, 'en')).toBe('Group name must contain 1–80 characters.');
    expect(displayMessage(notice, 'zh-CN')).toBe('分组名称需为 1–80 个字符');
    expect(formatError('monitor_interval_invalid', { min: 1, max: 60 }, 'en')).toContain('1 to 60 minutes');
  });
  it.each([
    [{ code: 'monitor_not_found' }, 'Monitor not found.'],
    [{}, 'The request failed. Please try again later.'],
    [{ code: 'unknown_error' }, 'The request failed. Please try again later.'],
    [
      { code: 'text_length', params: { field: 'event_title', max: 120 } },
      'Event title must contain 1–120 characters.',
    ],
  ])('localizes known codes and uses a generic message for invalid errors: %j', async (body, expected) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body, { status: 400 })));
    const error: unknown = await api('/api/test').catch((value) => value);
    expect(displayMessage(errorMessage(error, 'error.request'), 'en')).toBe(expected);
    expect(error).toHaveProperty('status', 400);
  });
  it('localizes an expired session and network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response('<html>Login</html>', { headers: { 'Content-Type': 'text/html' } })),
    );
    const error: unknown = await api('/api/test').catch((value) => value);
    expect(displayMessage(errorMessage(error, 'error.request'), 'en')).toContain('session may have expired');
    expect(
      displayMessage(errorMessage(new TypeError('Failed to fetch'), 'error.request'), 'zh-CN'),
    ).toContain('网络连接失败');
  });
});
