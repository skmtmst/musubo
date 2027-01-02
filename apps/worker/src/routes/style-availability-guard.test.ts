import { Hono, type ErrorHandler } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ACCOUNT_STYLES, AVAILABLE_ACCOUNT_STYLES, checkSelectableAccountStyle, DEFAULT_TENANT_ID, selectableAccountStyles, type AccountStyle } from '@line-crm/shared';
import { createStepUpGrant } from '@line-crm/db';
import { apiContractMiddleware } from '../middleware/api-contract.js';
import { unhandledWorkerError } from '../lib/unhandled-error.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { initializeAccountStyle, profile } from '../services/style-setup.js';
import { lineAccounts } from './line-accounts.js';
import { styles } from './styles.js';
import type { Env } from '../worker-env.js';

vi.mock('../services/codex-slack-relay.js', () => ({ reportHarnessErrorToSlack: vi.fn(async () => false) }));

const ENCRYPTION_KEY = btoa('0123456789abcdef0123456789abcdef');
const PREPARING_STYLES = ACCOUNT_STYLES.filter(
  (style): style is AccountStyle => !AVAILABLE_ACCOUNT_STYLES.includes(style),
);

const connectBody = {
  name: '見本店舗',
  channelId: '123456789',
  channelSecret: 'messaging-secret-value',
  loginChannelId: '2007123456',
  loginChannelSecret: 'login-secret-value',
  importFriends: false,
};

const manualCreateBody = {
  channelId: '987654321',
  name: '見本手動店舗',
  channelAccessToken: 'issued-token',
  channelSecret: 'messaging-secret-value',
  loginChannelId: '2009624792',
  loginChannelSecret: 'login-secret-value',
  liffId: '2009624792-AUTO01',
};

function installLineFetchStub() {
  const spy = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    if (url.endsWith('/v2/oauth/accessToken')) {
      return Response.json({ access_token: 'issued-token', expires_in: 2_592_000, token_type: 'Bearer' });
    }
    if (url.endsWith('/v2/bot/info')) {
      return Response.json({
        displayName: '見本公式アカウント',
        pictureUrl: 'https://example.com/icon.png',
        basicId: '@sampleshop',
        chatMode: 'bot',
      });
    }
    if (url.endsWith('/v2/bot/channel/webhook/endpoint') && method === 'PUT') return Response.json({});
    if (url.endsWith('/v2/bot/channel/webhook/endpoint')) {
      const channelId = url.includes('987654321') ? '987654321' : '123456789';
      return Response.json({ endpoint: `http://localhost/webhook/${channelId}`, active: true });
    }
    if (url.includes('/v2/bot/followers/ids')) return Response.json({ userIds: [] });
    if (url.endsWith('/v2/bot/channel/webhook/test')) return Response.json({ success: true });
    if (url.endsWith('/liff/v1/apps') && method === 'GET') return Response.json({ apps: [] });
    if (url.endsWith('/liff/v1/apps') && method === 'POST') return Response.json({ liffId: '2007123456-auto' });
    if (url.includes('/liff/v1/apps/') && method === 'PUT') return Response.json({});
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}

describe('利用可能スタイルのAPI境界と既存準備中スタイルの保存保護', () => {
  let f: ReturnType<typeof createTestD1>;
  let app: Hono<Env>;

  beforeEach(() => {
    f = createTestD1();
    f.raw
      .prepare("INSERT OR IGNORE INTO tenants(id, name) VALUES(?, '見本統括')")
      .run(DEFAULT_TENANT_ID);
    f.raw
      .prepare(
        "INSERT INTO staff_members(id, name, role, access_level, account_scope, is_active, api_key, tenant_id) VALUES('owner-1', '見本オーナー', 'owner', 'full', 'all', 1, 'key-owner-1', ?)",
      )
      .run(DEFAULT_TENANT_ID);

    app = new Hono<Env>();
    app.use('*', apiContractMiddleware);
    app.use('*', async (c, next) => {
      c.set('staff', {
        id: 'owner-1',
        name: '見本オーナー',
        role: 'owner',
        readOnly: false,
        tenantId: DEFAULT_TENANT_ID,
        permissionKeys: [],
      });
      await next();
    });
    app.route('/', lineAccounts);
    app.route('/', styles);
    app.onError(unhandledWorkerError as ErrorHandler);
  });

  afterEach(() => {
    f.raw.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const send = async (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(
      path,
      {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      {
        DB: f.db,
        LINE_CREDENTIAL_ENCRYPTION_KEY: ENCRYPTION_KEY,
        STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core',
        STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_opts',
      } as Env['Bindings'],
    );

  async function issueConnectStepUpToken(): Promise<string> {
    const rawToken = `step-up-${crypto.randomUUID()}`;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawToken));
    const tokenHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    await createStepUpGrant(f.db, {
      tokenHash,
      staffId: 'owner-1',
      purpose: 'line_account.connect',
      expiresAt: '2099-01-01T00:00:00Z',
    });
    return rawToken;
  }

  test('選べるスタイルの正本は standard と restaurant のみで hotel を含まない', () => {
    expect([...AVAILABLE_ACCOUNT_STYLES]).toEqual(['standard', 'restaurant']);
    expect(PREPARING_STYLES).toEqual(['ec', 'salon', 'consult', 'lesson', 'hotel']);
    expect(ACCOUNT_STYLES).toContain('hotel');
  });

  test('検証環境では全部選べ、本番と環境が分からない時は承認済みの物だけ', () => {
    for (const style of ACCOUNT_STYLES) expect(checkSelectableAccountStyle(style, null, 'staging').ok).toBe(true);
    for (const env of ['production', undefined, '', 'stagin']) {
      expect(selectableAccountStyles(env)).toBe(AVAILABLE_ACCOUNT_STYLES);
      for (const style of PREPARING_STYLES) expect(checkSelectableAccountStyle(style, null, env)).toEqual({ ok: false, code: 'style_not_available' });
    }
  });

  test.each(
    PREPARING_STYLES.flatMap((style) => [
      { endpoint: '/api/line-accounts/connect/check', style, payload: { ...connectBody, style } },
      { endpoint: '/api/line-accounts/connect', style, payload: { ...connectBody, style } },
      { endpoint: '/api/line-accounts', style, payload: { ...manualCreateBody, style } },
    ]),
  )('$endpoint は準備中の $style を 422 と日本語理由で断り、LINE通信も行作成もしない', async ({ endpoint, payload }) => {
    const lineFetch = vi.fn();
    vi.stubGlobal('fetch', lineFetch);
    const stepUp: Record<string, string> =
      endpoint === '/api/line-accounts' ? { 'x-step-up-token': await issueConnectStepUpToken() } : {};

    const res = await send(endpoint, 'POST', payload, stepUp);
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      success: false;
      error: { code: string; message: string; fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('style_not_available');
    expect(body.error.message).toContain('このスタイルは準備中です');
    expect(body.error.fieldErrors).toEqual([
      { field: 'style', message: expect.stringContaining('このスタイルは準備中です') },
    ]);
    expect(lineFetch).not.toHaveBeenCalled();
    expect(f.raw.prepare('SELECT COUNT(*) AS n FROM line_accounts').get()).toEqual({ n: 0 });
    expect(f.raw.prepare('SELECT COUNT(*) AS n FROM account_styles').get()).toEqual({ n: 0 });
  });

  test.each([
    '/api/line-accounts/connect/check',
    '/api/line-accounts/connect',
    '/api/line-accounts',
  ])('%s は登録のない unknown_style を 422 と日本語理由で断り、LINE通信も行作成もしない', async (endpoint) => {
    const lineFetch = vi.fn();
    vi.stubGlobal('fetch', lineFetch);
    const stepUp: Record<string, string> =
      endpoint === '/api/line-accounts' ? { 'x-step-up-token': await issueConnectStepUpToken() } : {};
    const base = endpoint === '/api/line-accounts' ? manualCreateBody : connectBody;

    const res = await send(endpoint, 'POST', { ...base, style: 'unknown_style' }, stepUp);
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      success: false;
      error: { code: string; message: string; fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(body.error.code).toBe('invalid_style');
    expect(body.error.message).toMatch(/[ぁ-んァ-ヶ一-龠]/u);
    expect(body.error.fieldErrors).toEqual([{ field: 'style', message: body.error.message }]);
    expect(lineFetch).not.toHaveBeenCalled();
    expect(f.raw.prepare('SELECT COUNT(*) AS n FROM line_accounts').get()).toEqual({ n: 0 });
  });

  test.each([
    '/api/line-accounts/connect/check',
    '/api/line-accounts/connect',
    '/api/line-accounts',
  ])('%s は未公開の hotel を 422 と日本語理由で断り、LINE通信も行作成もしない', async (endpoint) => {
    const lineFetch = vi.fn();
    vi.stubGlobal('fetch', lineFetch);
    const stepUp: Record<string, string> =
      endpoint === '/api/line-accounts' ? { 'x-step-up-token': await issueConnectStepUpToken() } : {};
    const base = endpoint === '/api/line-accounts' ? manualCreateBody : connectBody;

    const res = await send(endpoint, 'POST', { ...base, style: 'hotel' }, stepUp);
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      success: false;
      error: { code: string; message: string; fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(body.error.code).toBe('style_not_available');
    expect(body.error.message).toContain('このスタイルは準備中です');
    expect(body.error.fieldErrors).toEqual([{ field: 'style', message: body.error.message }]);
    expect(lineFetch).not.toHaveBeenCalled();
    expect(f.raw.prepare('SELECT COUNT(*) AS n FROM line_accounts').get()).toEqual({ n: 0 });
    expect(f.raw.prepare('SELECT COUNT(*) AS n FROM account_styles').get()).toEqual({ n: 0 });
  });

  test.each([undefined, ...AVAILABLE_ACCOUNT_STYLES] as const)(
    'アカウント作成の3口は利用可能な style=%s を受け付ける',
    async (style) => {
      installLineFetchStub();

      const checkRes = await send('/api/line-accounts/connect/check', 'POST', {
        ...connectBody,
        channelId: '111111111',
        ...(style ? { style } : {}),
      });
      expect(checkRes.status).toBe(200);

      const connectRes = await send('/api/line-accounts/connect', 'POST', {
        ...connectBody,
        channelId: '123456789',
        loginChannelId: '2007123456',
        ...(style ? { style } : {}),
      });
      expect(connectRes.status).toBe(201);
      const connectedId = ((await connectRes.json()) as { data: { id: string } }).data.id;
      const connectedProfile = await profile(f.db, connectedId);
      expect(connectedProfile?.style).toBe(style ?? 'standard');
      expect(connectedProfile?.selection_mode).toBe(style ? 'configured' : 'later');

      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
        const url = String(input);
        if (url.endsWith('/v2/oauth/accessToken') || url.endsWith('/oauth2/v3/token')) {
          return Response.json({ access_token: 'issued-token', expires_in: 900, token_type: 'Bearer' });
        }
        if (url.endsWith('/v2/bot/info')) {
          return Response.json({ userId: 'Ubot987654321', displayName: '見本手動店舗', basicId: '@manualshop', chatMode: 'bot' });
        }
        if (url.endsWith('/v2/bot/channel/webhook/endpoint')) {
          return Response.json({ endpoint: 'http://localhost/webhook/987654321', active: true });
        }
        if (url.endsWith('/v2/bot/channel/webhook/test') && init.method === 'POST') {
          return Response.json({ success: true });
        }
        if (url.includes('/v2/bot/followers/ids')) return Response.json({ userIds: [] });
        return new Response(null, { status: 404 });
      }));
      const createRes = await send(
        '/api/line-accounts',
        'POST',
        { ...manualCreateBody, ...(style ? { style } : {}) },
        { 'x-step-up-token': await issueConnectStepUpToken() },
      );
      expect(createRes.status).toBe(201);
      const createdId = ((await createRes.json()) as { data: { id: string } }).data.id;
      const createdProfile = await profile(f.db, createdId);
      expect(createdProfile?.style).toBe(style ?? 'standard');
    },
  );

  test.each(PREPARING_STYLES)(
    'PUT /api/dashboard/style（通常・registration=1・answers.style）は準備中の %s への変更を日本語理由つき422で断る',
    async (style) => {
      f.raw
        .prepare(
          "INSERT INTO line_accounts(id, channel_id, name, channel_access_token, channel_secret, liff_id, tenant_id, created_by_staff_id) VALUES('acc-ready', '555555555', '見本店舗', 'token', 'secret', 'liff-ready', ?, 'owner-1')",
        )
        .run(DEFAULT_TENANT_ID);
      await initializeAccountStyle(f.db, 'acc-ready', DEFAULT_TENANT_ID, 'owner-1');

      for (const [query, body] of [
        ['account_id=acc-ready', { expectedVersion: 1, style }],
        ['account_id=acc-ready&registration=1', { expectedVersion: 1, style }],
        ['account_id=acc-ready', { expectedVersion: 1, answers: { style: { mode: 'configured', value: style } } }],
      ] as const) {
        const res = await send(`/api/dashboard/style?${query}`, 'PUT', body);
        expect(res.status).toBe(422);
        const json = (await res.json()) as {
          error: { code: string; message: string; fieldErrors: Array<{ field: string; message: string }> };
        };
        expect(json.error.code).toBe('style_not_available');
        expect(json.error.message).toContain('このスタイルは準備中です');
        expect(json.error.fieldErrors).toEqual([
          { field: 'style', message: expect.stringContaining('このスタイルは準備中です') },
        ]);
      }
      expect((await profile(f.db, 'acc-ready'))?.style).toBe('standard');
    },
  );

  test.each(PREPARING_STYLES)(
    'すでに準備中の %s になっているアカウントは他項目の保存を通し、別の準備中スタイルへの変更は断る',
    async (style) => {
      const accountId = `acc-${style}`;
      f.raw
        .prepare(
          "INSERT INTO line_accounts(id, channel_id, name, channel_access_token, channel_secret, liff_id, tenant_id, created_by_staff_id) VALUES(?, ?, '既存店舗', 'token', 'secret', ?, ?, 'owner-1')",
        )
        .run(accountId, `777${style}`, `liff-${style}`, DEFAULT_TENANT_ID);
      await initializeAccountStyle(f.db, accountId, DEFAULT_TENANT_ID, 'owner-1', style);

      const answerKey = style === 'ec' || style === 'standard' ? 'content' : 'reminders';
      const omittedStyleRes = await send(`/api/dashboard/style?account_id=${accountId}`, 'PUT', {
        expectedVersion: 1,
        answers: { [answerKey]: { mode: 'later' } },
      });
      expect(omittedStyleRes.status).toBe(200);

      const sameStyleRes = await send(`/api/dashboard/style?account_id=${accountId}`, 'PUT', {
        expectedVersion: 2,
        style,
        settings: { returnDays: 45 },
      });
      expect(sameStyleRes.status).toBe(200);

      const modeRes = await send(`/api/dashboard/style?account_id=${accountId}`, 'PUT', {
        expectedVersion: 3,
        styleMode: 'later',
      });
      expect(modeRes.status).toBe(200);

      const cardsRes = await send(`/api/dashboard/style/cards?account_id=${accountId}`, 'PUT', {
        expectedVersion: 4,
        metricIds: ['bookings'],
      });
      expect(cardsRes.status).toBe(200);

      const accountNameRes = await send(`/api/line-accounts/${accountId}`, 'PATCH', {
        name: '名前変更後の店舗',
      });
      expect(accountNameRes.status).toBe(200);
      const accountRoleRes = await send(`/api/line-accounts/${accountId}`, 'PATCH', {
        role: '本店',
      });
      expect(accountRoleRes.status).toBe(200);
      expect(f.raw.prepare('SELECT name, role FROM line_accounts WHERE id=?').get(accountId)).toEqual({
        name: '名前変更後の店舗',
        role: '本店',
      });

      const otherPreparing = PREPARING_STYLES.find((candidate) => candidate !== style)!;
      const switchPreparingRes = await send(`/api/dashboard/style?account_id=${accountId}`, 'PUT', {
        expectedVersion: 5,
        style: otherPreparing,
      });
      expect(switchPreparingRes.status).toBe(422);
      expect(((await switchPreparingRes.json()) as { error: { code: string } }).error.code).toBe('style_not_available');
      expect((await profile(f.db, accountId))?.style).toBe(style);
    },
  );
});
