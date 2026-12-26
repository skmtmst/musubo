import { restaurantMenuLiffToken, restaurantMenuLiffUrl } from '@line-crm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app as rootApp } from '../index.js';
import { restaurantReservationEmbed } from '../services/restaurant-media-links.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const execCtx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36';
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36';

function extractDesktopQrTarget(html: string): URL {
  const match = html.match(/\/api\/qr\?size=240x240&data=([^"&]+)/);
  expect(match).toBeTruthy();
  return new URL(decodeURIComponent(match![1]));
}

function extractMobileButtonHref(html: string): string {
  const match = html.match(/<a href="([^"]+)" class="btn">LINEで開く<\/a>/);
  expect(match).toBeTruthy();
  return match![1]
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

describe('飲食店の通常ブラウザ向け LINE 起動案内 GET /o', () => {
  let db: SqliteD1;

  beforeEach(() => {
    db = createTestD1({ loginPolicy: 'off' });
    db.raw.exec(`
      INSERT INTO tenants(id,name,feature_packs) VALUES('t1','見本統括','["restaurant"]');
      INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id,tenant_id)
        VALUES('a1','ch1','見本食堂LINE','test-only-token','secret','login1','1234-abcdef','t1');
      INSERT INTO account_styles(line_account_id,style,selected_at,updated_at)
        VALUES('a1','restaurant',datetime('now'),datetime('now'));
      INSERT INTO staff_members(id,name,role,access_level,api_key,permission_keys,account_scope,tenant_id)
        VALUES('staff1','見本管理者','owner','full','staff-key','[]','all','t1');
      INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES('org1','a1','t1','見本食堂');
      INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone)
        VALUES('store1','org1','見本食堂','s1','a1','Asia/Tokyo');
      INSERT INTO rt_reservation_links(store_id,token)
        VALUES('store1','store_token-01');
    `);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.raw.close();
  });

  const requestOpen = (query: string, ua = DESKTOP_UA) =>
    rootApp.request(
      `/o?${query}`,
      { headers: { 'user-agent': ua } },
      { DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as unknown as Env['Bindings'],
      execCtx,
    );

  it('PC・iPhone・Android の通常ブラウザから page=restaurant と token・view=mine を LIFF URL へ引き継ぐ', async () => {
    const desktopRes = await requestOpen('liffId=1234-abcdef&page=restaurant&token=store_token-01&view=mine', DESKTOP_UA);
    expect(desktopRes.status).toBe(200);
    const desktopTarget = extractDesktopQrTarget(await desktopRes.text());
    expect(desktopTarget.origin).toBe('https://liff.line.me');
    expect(desktopTarget.pathname).toBe('/1234-abcdef');
    expect(Object.fromEntries(desktopTarget.searchParams.entries())).toEqual({
      liffId: '1234-abcdef',
      page: 'restaurant',
      token: 'store_token-01',
      view: 'mine',
    });

    const iosRes = await requestOpen('liffId=1234-abcdef&page=restaurant&token=store_token-01', IOS_UA);
    expect(iosRes.status).toBe(200);
    const iosHtml = await iosRes.text();
    const iosTarget = new URL(extractMobileButtonHref(iosHtml));
    expect(iosTarget.origin).toBe('https://liff.line.me');
    expect(iosTarget.pathname).toBe('/1234-abcdef');
    expect(Object.fromEntries(iosTarget.searchParams.entries())).toEqual({
      liffId: '1234-abcdef',
      page: 'restaurant',
      token: 'store_token-01',
    });
    expect(iosHtml).toContain('長押し');

    const androidRes = await requestOpen('liffId=1234-abcdef&page=restaurant&token=store_token-01&view=mine', ANDROID_UA);
    expect(androidRes.status).toBe(200);
    const androidHref = extractMobileButtonHref(await androidRes.text());
    expect(androidHref.startsWith('intent://liff.line.me/1234-abcdef?')).toBe(true);
    expect(androidHref).toContain('package=jp.naver.line.android;');
    const fallbackMatch = androidHref.match(/S\.browser_fallback_url=([^;]+);end$/);
    expect(fallbackMatch).toBeTruthy();
    const fallbackUrl = new URL(decodeURIComponent(fallbackMatch![1]));
    expect(fallbackUrl.origin).toBe('https://liff.line.me');
    expect(fallbackUrl.pathname).toBe('/1234-abcdef');
    expect(Object.fromEntries(fallbackUrl.searchParams.entries())).toEqual({
      liffId: '1234-abcdef',
      page: 'restaurant',
      token: 'store_token-01',
      view: 'mine',
    });
  });

  it.each([
    'evil',
    'admin',
    'book',
    'form',
    'https://evil.example/steal',
    '//evil.example/steal',
    'javascript:alert(1)',
  ])('許可していない page (%s) は通さず、token・view・外部URL引数も一切渡さない', async (disallowedPage) => {
    const res = await requestOpen(
      `liffId=1234-abcdef&page=${encodeURIComponent(disallowedPage)}&token=store_token-01&view=mine&redirect=https%3A%2F%2Fevil.example&next=https%3A%2F%2Fevil.example`,
    );
    expect(res.status).toBe(200);
    const target = extractDesktopQrTarget(await res.text());
    expect(target.origin).toBe('https://liff.line.me');
    expect(target.pathname).toBe('/1234-abcdef');
    expect(target.searchParams.get('page')).toBeNull();
    expect(target.searchParams.get('token')).toBeNull();
    expect(target.searchParams.get('view')).toBeNull();
    expect(target.searchParams.get('redirect')).toBeNull();
    expect(target.searchParams.get('next')).toBeNull();
  });

  it('token・view・liffId の形式を検証し、不正な値や外部URLへの誘導穴を通さない', async () => {
    for (const badLiffId of ['https://evil.example', '1234-abc@evil.example', '1234-abc/evil', '../evil']) {
      const rejected = await requestOpen(`liffId=${encodeURIComponent(badLiffId)}&page=restaurant&token=store_token-01`);
      expect(rejected.status).toBe(400);
    }

    for (const badToken of [
      'tok&redirect=https://evil.example',
      'https://evil.example',
      'tok/../../etc',
      '<script>alert(1)</script>',
      'token with space',
      'a'.repeat(129),
    ]) {
      const res = await requestOpen(
        `liffId=1234-abcdef&page=restaurant&token=${encodeURIComponent(badToken)}&view=mine&id=extra&slug=extra&url=https%3A%2F%2Fevil.example`,
      );
      expect(res.status).toBe(200);
      const target = extractDesktopQrTarget(await res.text());
      expect(target.origin).toBe('https://liff.line.me');
      expect(Object.fromEntries(target.searchParams.entries())).toEqual({
        liffId: '1234-abcdef',
        page: 'restaurant',
        view: 'mine',
      });
    }

    for (const badView of ['history', 'admin', 'https://evil.example', 'mine&redirect=https://evil.example']) {
      const res = await requestOpen(
        `liffId=1234-abcdef&page=restaurant&token=store_token-01&view=${encodeURIComponent(badView)}`,
      );
      expect(res.status).toBe(200);
      const target = extractDesktopQrTarget(await res.text());
      expect(Object.fromEntries(target.searchParams.entries())).toEqual({
        liffId: '1234-abcdef',
        page: 'restaurant',
        token: 'store_token-01',
      });
    }

    // salon-book に token や view=mine を混ぜても通さない。
    const crossRes = await requestOpen('liffId=1234-abcdef&page=salon-book&token=store_token-01&view=mine');
    expect(crossRes.status).toBe(200);
    const crossTarget = extractDesktopQrTarget(await crossRes.text());
    expect(crossTarget.searchParams.get('page')).toBe('salon-book');
    expect(crossTarget.searchParams.get('token')).toBeNull();
    expect(crossTarget.searchParams.get('view')).toBeNull();
  });

  it('token をログ出力にも流入計測・監査テーブルにも残さない', async () => {
    const canaryToken = 'tok_canary_9f8e7d6c_secret';
    const logged: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
      });
    }

    const prepareSpy = vi.spyOn(db.db, 'prepare');
    const mobileRes = await requestOpen(`liffId=1234-abcdef&page=restaurant&token=${canaryToken}&view=mine`, IOS_UA);
    const desktopRes = await requestOpen(`liffId=1234-abcdef&page=restaurant&token=${canaryToken}`, DESKTOP_UA);
    expect(mobileRes.status).toBe(200);
    expect(desktopRes.status).toBe(200);

    expect(logged.join('\n')).not.toContain(canaryToken);
    expect(JSON.stringify(prepareSpy.mock.calls)).not.toContain(canaryToken);
    expect(db.raw.prepare('SELECT COUNT(*) n FROM ref_tracking').get()).toEqual({ n: 0 });
  });

  it('配布済みの LIFF 直リンク・リッチメニュー・旧 /book からの案内をすべて維持する', async () => {
    // 配布済みリンクおよび管理画面の予約リンク発行口の形を維持する（リッチメニューのトークン抽出とも整合）。
    const embed = restaurantReservationEmbed('1234-abcdef', 'store_token-01');
    expect(embed.url).toBe('https://liff.line.me/1234-abcdef?page=restaurant&token=store_token-01');
    const menuUrl = restaurantMenuLiffUrl({ liffId: '1234-abcdef', token: 'store_token-01' });
    expect(restaurantMenuLiffToken(menuUrl, '1234-abcdef')).toBe('store_token-01');

    const issuedRes = await rootApp.request(
      '/api/restaurant-test/reservation-link?account_id=a1',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer staff-key',
          'X-Line-Account-Id': 'a1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ storeId: 'store1' }),
      },
      { DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as unknown as Env['Bindings'],
      execCtx,
    );
    expect(issuedRes.status).toBe(200);
    const issued = (await issuedRes.json()) as { data: { url: string } };
    expect(issued.data.url).toBe('https://liff.line.me/1234-abcdef?page=restaurant&token=store_token-01');

    // 旧 /book?liffId=... から案内される /o リンクをそのまま開くと、page=restaurant と token を保って LIFF URL へ到達する。
    const oldBookRes = await rootApp.request(
      '/book?liffId=1234-abcdef',
      { headers: { 'user-agent': IOS_UA } },
      { DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as unknown as Env['Bindings'],
      execCtx,
    );
    expect(oldBookRes.status).toBe(200);
    const oldBookHtml = await oldBookRes.text();
    const entryMatch = oldBookHtml.match(/href="(\/o\?[^"]+)"/);
    expect(entryMatch).toBeTruthy();
    const entryPath = entryMatch![1].replace(/&amp;/g, '&');
    const followedRes = await rootApp.request(
      entryPath,
      { headers: { 'user-agent': IOS_UA } },
      { DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as unknown as Env['Bindings'],
      execCtx,
    );
    expect(followedRes.status).toBe(200);
    const followedTarget = new URL(extractMobileButtonHref(await followedRes.text()));
    expect(Object.fromEntries(followedTarget.searchParams.entries())).toEqual({
      liffId: '1234-abcdef',
      page: 'restaurant',
      token: 'store_token-01',
    });
  });
});
