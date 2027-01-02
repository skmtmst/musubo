import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { getLineAccountById } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { QA_STAGING_DATABASE } from '../services/staging-qa-safety.js';
import { SCHEDULED_CRONS, STAGING_BANNER_GENERATION_CRON, STAGING_LINE_TOKEN_REFRESH_CRON } from '../services/scheduled-job-isolation.js';
import { scheduled } from './scheduled.js';
import * as tokenRefresh from '../services/token-refresh.js';

const heldSweep = vi.hoisted(() => vi.fn(async () => ({ checked: 0, deleted: 0, failed: 0 })));
vi.mock('../services/restaurant-media-email-import.js', async original => ({
  ...await original<Record<string, unknown>>(), expireHeldReservationEmails: heldSweep,
}));

const staging = {
  DEPLOY_ENV: 'staging',
  WORKER_NAME: 'nen-line-stg',
  D1_DATABASE_ID: QA_STAGING_DATABASE,
  WORKER_PUBLIC_URL: 'https://stg-api.musubo.jp',
  LINE_CREDENTIAL_ENCRYPTION_KEY: 'A'.repeat(43),
} as const;

function tick(cron: string, bindings: Partial<Env['Bindings']>) {
  return scheduled(
    { cron, scheduledTime: Date.now() } as ScheduledEvent,
    bindings as Env['Bindings'],
    {} as ExecutionContext,
  );
}

describe('staging LINE token renewal', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    heldSweep.mockClear();
    vi.restoreAllMocks();
  });

  it('検証環境の実際の5分tickで保留メールの期限を掃除し、環境や機能が一致しなければ動かさない', async () => {
    const { db, raw } = createTestD1();
    try {
      await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db, RESTAURANT_TEST_ENABLED: 'true' });
      expect(heldSweep).toHaveBeenCalledOnce();
      expect(heldSweep).toHaveBeenCalledWith(expect.objectContaining({ DB: db }), expect.objectContaining({ maxPerRun: 200, now: expect.any(Date) }));
      heldSweep.mockClear();
      await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db, RESTAURANT_TEST_ENABLED: 'false' });
      await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db, RESTAURANT_TEST_ENABLED: 'true', D1_DATABASE_ID: 'incorrect-db' });
      await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db, RESTAURANT_TEST_ENABLED: 'true', DEPLOY_ENV: 'production' });
      expect(heldSweep).not.toHaveBeenCalled();
    } finally { raw.close(); }
  });

  it('トークン更新が失敗しても保留メールを掃除し、更新失敗を隠さない', async () => {
    const { db, raw } = createTestD1();
    try {
      vi.spyOn(tokenRefresh, 'refreshLineAccessTokens').mockRejectedValueOnce(new Error('token refresh failed'));
      await expect(tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db, RESTAURANT_TEST_ENABLED: 'true' })).rejects.toThrow('token refresh failed');
      expect(heldSweep).toHaveBeenCalledOnce();
    } finally { raw.close(); }
  });

  it('registers dedicated renewal, banner and disabled HQ purge ticks in staging', async () => {
    const { unstable_readConfig } = await import('wrangler');
    const config = unstable_readConfig({ config: fileURLToPath(new URL('../../wrangler.staging.toml', import.meta.url)) });
    expect(config.triggers?.crons).toEqual([STAGING_LINE_TOKEN_REFRESH_CRON, STAGING_BANNER_GENERATION_CRON, SCHEDULED_CRONS.hqMediaPurge]);
    expect(config.vars?.HQ_MEDIA_PURGE_ENABLED).toBe('false');
    expect(config.workflows).toEqual([{
      binding: 'BANNER_GENERATION_WORKFLOW', name: 'musubo-banner-generation-stg', class_name: 'BannerGenerationWorkflow',
    }]);
  });

  it('renews an expired token from stored credentials and skips fresh and inactive accounts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-22T02:00:00Z'));
    const { db, raw } = createTestD1();
    const insert = raw.prepare(`INSERT INTO line_accounts (id, name, channel_id, channel_secret,
      channel_access_token, token_expires_at, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    insert.run('expired', 'Expired', '1001', 'test-secret', 'expired-token', '2026-11-21T00:00:00Z', 1);
    insert.run('fresh', 'Fresh', '1002', 'test-secret', 'fresh-token', '2026-12-22T00:00:00Z', 1);
    insert.run('inactive', 'Inactive', '1003', 'test-secret', 'inactive-token', '2026-11-21T00:00:00Z', 0);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.line.me/v2/oauth/accessToken');
      expect(new URLSearchParams(init?.body as URLSearchParams).get('client_id')).toBe('1001');
      return Response.json({ access_token: 'renewed-token', expires_in: 30 * 86_400, token_type: 'Bearer' });
    });
    vi.stubGlobal('fetch', fetchMock);

    await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db });
    await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const updated = await getLineAccountById(db, 'expired', staging.LINE_CREDENTIAL_ENCRYPTION_KEY);
    expect(updated).toMatchObject({
      channel_access_token: 'renewed-token',
      token_expires_at: '2026-12-22T11:00:00.000+09:00',
    });
    expect(updated?.channel_access_token_encrypted).toMatch(/^v1\./);
    expect(updated?.channel_access_token_encrypted).not.toContain('renewed-token');
  });

  it('ignores delivery in staging and renewal in a mismatched environment', async () => {
    const db = { prepare: vi.fn(() => { throw new Error('no database access expected'); }) } as unknown as D1Database;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await tick(SCHEDULED_CRONS.delivery, { ...staging, DB: db });
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, RESTAURANT_TEST_ENABLED: 'true', D1_DATABASE_ID: 'incorrect-db' });
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, RESTAURANT_TEST_ENABLED: 'true', STAGING_QA_OUTBOUND_DISABLED: 'true' });
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, RESTAURANT_TEST_ENABLED: 'true', DEPLOY_ENV: 'production' });

    await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db, D1_DATABASE_ID: 'incorrect-db' });
    await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db, DEPLOY_ENV: 'production' });
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, DEPLOY_ENV: 'production' });
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, STAGING_QA_OUTBOUND_DISABLED: 'true' });
    await tick(SCHEDULED_CRONS.delivery, { ...staging, DB: db, DEPLOY_ENV: 'production' });
    expect(db.prepare).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('検証の2分ごとの tick は予約した投稿を出す処理を呼び、外への送信を止めているあいだ・Googleビジネスを切った環境では呼ばない', async () => {
    const posts = await import('../routes/restaurant-google-posts.js');
    const due = vi.spyOn(posts, 'publishDueGooglePosts').mockResolvedValue({ published: 0, failed: 0, unknown: 0 });
    const banners = await import('../services/banner-jobs.js');
    vi.spyOn(banners, 'processDueBannerGenerations').mockResolvedValue(undefined as never);
    const db = {} as D1Database;
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, GOOGLE_BUSINESS_ENABLED: 'true' });
    expect(due).toHaveBeenCalledOnce();
    expect(due.mock.calls[0]![1]).toEqual({ now: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, GOOGLE_BUSINESS_ENABLED: 'true', STAGING_QA_OUTBOUND_DISABLED: 'true' });
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, GOOGLE_BUSINESS_ENABLED: 'false' });
    await tick(STAGING_BANNER_GENERATION_CRON, { ...staging, DB: db, GOOGLE_BUSINESS_ENABLED: 'true', DEPLOY_ENV: 'production' });
    expect(due).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it('検証の2分tickは顧客通知の後に満席を見直し、顧客通知の失敗を分離し、大量配信を呼ばない', async () => {
    const customer = await import('../services/restaurant-customer-booking.js');
    const inventory = await import('../services/restaurant-inventory-rules.js');
    const banners = await import('../services/banner-jobs.js');
    const broadcasts = await import('../features/broadcasts/broadcast/index.js');
    const calls: string[] = [];
    const recovery = vi.spyOn(customer, 'recoverRestaurantCustomerNotices').mockImplementation(async () => { calls.push('customer'); throw new Error('fixture'); });
    const review = vi.spyOn(inventory, 'processRestaurantInventoryRuleQueue').mockImplementation(async () => { calls.push('inventory'); });
    vi.spyOn(banners, 'processDueBannerGenerations').mockResolvedValue(undefined as never);
    const bulk = vi.spyOn(broadcasts, 'processScheduledBroadcasts').mockResolvedValue(undefined as never);
    const env = { ...staging, DB: {} as D1Database, RESTAURANT_TEST_ENABLED: 'true' };
    await tick(STAGING_BANNER_GENERATION_CRON, env);
    expect(calls).toEqual(['customer', 'inventory']);
    expect(bulk).not.toHaveBeenCalled();
    recovery.mockClear(); review.mockClear();
    for (const patch of [{ RESTAURANT_TEST_ENABLED: 'false' }, { STAGING_QA_OUTBOUND_DISABLED: 'true' }, { D1_DATABASE_ID: 'incorrect-db' }, { DEPLOY_ENV: 'production' }]) {
      await tick(STAGING_BANNER_GENERATION_CRON, { ...env, ...patch });
    }
    expect(review).not.toHaveBeenCalled();
    review.mockRejectedValueOnce(new Error('inventory fixture'));
    recovery.mockResolvedValueOnce(undefined as never);
    await expect(tick(STAGING_BANNER_GENERATION_CRON, env)).resolves.toBeUndefined();
    expect(recovery).toHaveBeenCalledOnce();
  });

  it('検証の5分tickは契約を作ってから金額を合わせ、決済の鍵が無い・外への送信を止めた・別の環境では動かさない', async () => {
    const contracts = await import('../services/musubo-core-subscription.js');
    const prices = await import('../services/musubo-recurring-prices.js');
    vi.spyOn(tokenRefresh, 'refreshLineAccessTokens').mockResolvedValue(undefined as never);
    const calls: string[] = [];
    vi.spyOn(contracts, 'sweepMusuboContracts').mockImplementation(async () => { calls.push('contracts'); return { attempted: 1, failed: 1 }; });
    vi.spyOn(prices, 'sweepMusuboRecurringPrices').mockImplementation(async () => { calls.push('prices'); return { attempted: 1, failed: 1 }; });
    const env = { ...staging, DB: {} as D1Database, STRIPE_SECRET_KEY: 'sk_test_fixture' };
    await expect(tick(STAGING_LINE_TOKEN_REFRESH_CRON, env)).resolves.toBeUndefined();
    expect(calls).toEqual(['contracts', 'prices']);
    for (const patch of [{ STRIPE_SECRET_KEY: undefined }, { STRIPE_SECRET_KEY: 'sk_live_fixture' }, { STAGING_QA_OUTBOUND_DISABLED: 'true' }, { D1_DATABASE_ID: 'incorrect-db' }, { DEPLOY_ENV: 'production' }]) {
      await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...env, ...patch });
    }
    expect(calls).toHaveLength(2);
  });

  it('検証の5分tickは注文の知らせを送り直し、外への送信を止めた・別の環境では動かさない', async () => {
    const shopping = await import('../features/shopping/index.js');
    vi.spyOn(tokenRefresh, 'refreshLineAccessTokens').mockResolvedValue(undefined as never);
    const events = vi.spyOn(shopping, 'runShoppingEvents').mockResolvedValue({ done: 0, failed: 0 });
    const env = { ...staging, DB: {} as D1Database };
    await tick(STAGING_LINE_TOKEN_REFRESH_CRON, env);
    expect(events).toHaveBeenCalledOnce();
    for (const patch of [{ STAGING_QA_OUTBOUND_DISABLED: 'true' }, { D1_DATABASE_ID: 'incorrect-db' }, { DEPLOY_ENV: 'production' }]) {
      await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...env, ...patch });
    }
    expect(events).toHaveBeenCalledOnce();
  });

  it('does not overwrite credentials changed while LINE is issuing a token', async () => {
    const { db, raw } = createTestD1();
    raw.prepare(`INSERT INTO line_accounts (id, name, channel_id, channel_secret, channel_access_token)
      VALUES ('account', 'Test', '1001', 'prior-secret', 'prior-token')`).run();
    const fetchMock = vi.fn(async () => {
      raw.prepare(`UPDATE line_accounts SET channel_secret = 'replacement-secret',
        channel_access_token = 'replacement-token' WHERE id = 'account'`).run();
      return Response.json({ access_token: 'late-token', expires_in: 30 * 86_400, token_type: 'Bearer' });
    });
    vi.stubGlobal('fetch', fetchMock);

    await tick(STAGING_LINE_TOKEN_REFRESH_CRON, { ...staging, DB: db });

    expect(fetchMock).toHaveBeenCalledOnce();
    const current = await getLineAccountById(db, 'account', staging.LINE_CREDENTIAL_ENCRYPTION_KEY);
    expect(current?.channel_access_token).toBe('replacement-token');
  });
});
