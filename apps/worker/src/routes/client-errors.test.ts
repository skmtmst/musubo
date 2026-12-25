import { afterEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';

const relayMocks = vi.hoisted(() => ({
  reportHarnessErrorToSlack: vi.fn<typeof import('../services/codex-slack-relay.js').reportHarnessErrorToSlack>(),
}));

vi.mock('../services/codex-slack-relay.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/codex-slack-relay.js')>();
  return {
    ...actual,
    reportHarnessErrorToSlack: relayMocks.reportHarnessErrorToSlack,
  };
});

import { clientErrors } from './client-errors.js';
import { harnessErrorIncidentKey } from '../services/slack-error-summary.js';

function app() {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: 'Owner', role: 'owner', readOnly: false });
    return next();
  });
  instance.route('/', clientErrors);
  return instance;
}

const env = {
  DB: {} as D1Database,
  IMAGES: {} as R2Bucket,
  ASSETS: {} as Fetcher,
  LINE_CHANNEL_SECRET: 'line-secret',
  LINE_CHANNEL_ACCESS_TOKEN: 'line-token',
  API_KEY: 'api-key',
  LIFF_URL: 'https://liff.example.test',
  LINE_CHANNEL_ID: 'line-channel',
  LINE_LOGIN_CHANNEL_ID: 'login-channel',
  LINE_LOGIN_CHANNEL_SECRET: 'login-secret',
  WORKER_URL: 'https://worker.example.test',
} as Env['Bindings'];

afterEach(() => {
  vi.restoreAllMocks();
  relayMocks.reportHarnessErrorToSlack.mockReset();
});

describe('client error reporting', () => {
  test('管理画面のエラーを受け付け、Slack転送結果と method・code を渡す', async () => {
    relayMocks.reportHarnessErrorToSlack.mockResolvedValueOnce(true);
    const response = await app().request('/api/client-errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: 'API 500: /api/friends',
        method: 'POST',
        code: 'FRIEND_SAVE_FAILED',
        path: 'https://admin.example.test/friends',
      }),
    }, env);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ success: true, delivered: true });
    expect(relayMocks.reportHarnessErrorToSlack).toHaveBeenCalledWith(
      env,
      expect.objectContaining({
        source: 'admin',
        message: 'API 500: /api/friends',
        method: 'POST',
        code: 'FRIEND_SAVE_FAILED',
        path: 'https://admin.example.test/friends',
      }),
    );
  });

  test('Slack未設定時は delivered: false を添えて 202 を返す', async () => {
    relayMocks.reportHarnessErrorToSlack.mockResolvedValueOnce(false);
    const response = await app().request('/api/client-errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '白い画面になった', path: 'https://admin.example.test/friends' }),
    }, env);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ success: true, delivered: false });
  });

  test('Slackへの転送が失敗したときは成功扱いにせず 502 を返す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    relayMocks.reportHarnessErrorToSlack.mockRejectedValueOnce(new Error('slack timeout'));
    const response = await app().request('/api/client-errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '白い画面になった', path: 'https://admin.example.test/friends' }),
    }, env);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      success: false,
      delivered: false,
      error: 'Slack relay failed',
    });
  });

  test('メッセージのない報告を拒否する', async () => {
    const response = await app().request('/api/client-errors', {
      method: 'POST',
      body: JSON.stringify({ path: '/friends' }),
    }, env);
    expect(response.status).toBe(400);
  });

  test('Slackの識別キーは固定の method と機械コードだけを区別し、自由文や秘密値を含めない', () => {
    const getKey = harnessErrorIncidentKey({
      source: 'admin',
      method: 'get',
      code: 'INTERNAL_SERVER_ERROR',
      path: 'https://admin.example.test/api/friends/secret-id',
      message: 'API 500: /api/friends',
    });
    const postKey = harnessErrorIncidentKey({
      source: 'admin',
      method: 'POST',
      code: 'FRIEND_UPDATE_FAILED',
      path: 'https://admin.example.test/api/friends/secret-id',
      message: 'API 500: /api/friends',
    });
    const untrustedKey = harnessErrorIncidentKey({
      source: 'admin',
      method: 'INVALID_METHOD',
      code: 'private-customer-9bc3b7b4-token=secret',
      path: 'https://admin.example.test/api/friends/secret-id',
      message: 'API 500: /api/friends',
    });

    expect(getKey).toBe('admin:GET:/api/friends:HTTP 500:INTERNAL_SERVER_ERROR');
    expect(postKey).toBe('admin:POST:/api/friends:HTTP 500:FRIEND_UPDATE_FAILED');
    expect(getKey).not.toBe(postKey);
    expect(untrustedKey).toBe('admin:/api/friends:HTTP 500');
    expect(untrustedKey).not.toMatch(/private|secret|INVALID/);

    // 区切りの _ を持たない単語、40字の16進文字列、メールの前半（点つき）、20字超の断片は通さない
    const lowerAllowed = harnessErrorIncidentKey({
      source: 'admin',
      method: 'POST',
      code: 'invalid_saved_form',
      path: 'https://admin.example.test/api/forms',
      message: 'API 503: /api/forms',
    });
    expect(lowerAllowed).toBe('admin:POST:/api/forms:HTTP 503:invalid_saved_form');

    for (const unsafeCode of [
      'tanaka',
      'TANAKA',
      'a9f4c2e81b03d74f9e2a1c8b7d6e5f4a3b2c1d0e',
      'taro.yamada',
      'tanaka.taro_01',
      'sk_live_abcdefghijklmnopqrstu',
    ]) {
      const key = harnessErrorIncidentKey({
        source: 'admin',
        method: 'POST',
        code: unsafeCode,
        path: 'https://admin.example.test/api/friends',
        message: 'API 500: /api/friends',
      });
      expect(key, unsafeCode).toBe('admin:POST:/api/friends:HTTP 500');
    }
  });
});
