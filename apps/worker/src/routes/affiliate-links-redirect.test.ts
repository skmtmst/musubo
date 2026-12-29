import { describe, it, expect, vi, beforeEach } from 'vitest';

// /r/:ref だけを試すため、DB の公開名を差し替え、ほかの機能は空の関数として依存解決する。
const dbMocks = {

  getLineAccounts: vi.fn().mockResolvedValue([]),
  getStaffByApiKey: vi.fn(),
  recoverStalledBroadcasts: vi.fn(),
  recoverStuckDeliveries: vi.fn(),
  // /r/:ref resolution helpers
  resolveEntryRouteRef: vi.fn(async (_db: unknown, ref: string) => ref),
  getEntryRouteByRefCode: vi.fn(),
  // 既定では停止経路を返さず、通常の命中と未検出を試す。
  getEntryRouteByRefCodeAny: vi.fn().mockResolvedValue(null),
  getTrafficPoolBySlug: vi.fn(),
  getTrafficPoolById: vi.fn(),
  getRandomPoolAccount: vi.fn(),
  getPoolAccounts: vi.fn(),
  getLineAccountById: vi.fn(),
  getAffiliateLinkByRefCode: vi.fn(),
  incrementAffiliateLinkClick: vi.fn(),
};
vi.mock('@line-crm/db', async (importOriginal) => {
  const { followTimeSql } = await importOriginal<typeof import('@line-crm/db')>();
  return { ...dbMocks, followTimeSql };
});

// 差替済みのヘルパを入口へ接続するため、モック登録後に読み込む。
const worker = (await import('../index.js')).default;

// 全問い合わせが差替済みヘルパを通るため、D1 本体には触れない。
const DB = {} as D1Database;

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';

const env = {
  DB,
  LIFF_URL: 'https://liff.line.me/1000000000-DefaultAA',
} as unknown as import('../index.js').Env['Bindings'];

function get(path: string) {
  return worker.fetch(
    new Request(`https://worker.example.com${path}`, {
      headers: { 'user-agent': MOBILE_UA },
    }),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.getLineAccounts.mockResolvedValue([]);
});

describe('/r/:ref — affiliate_links fallback', () => {
  it('(a) affiliate-only ref → landing page on the link account + click incremented', async () => {
    // entry_routes miss, affiliate_links hit.
    dbMocks.getEntryRouteByRefCode.mockResolvedValue(null);
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue({
      id: 'link-1',
      affiliate_id: 'aff-1',
      ref_code: 'aff123',
      label: null,
      line_account_id: 'acct-9',
      is_active: 1,
      created_at: '2026-01-01 00:00:00',
      click_count: 0,
    });
    dbMocks.getLineAccountById.mockResolvedValue({
      id: 'acct-9',
      liff_id: '2000000000-BbCcDd',
    });

    const res = await get('/r/aff123');
    expect(res.status).toBe(200);
    const html = await res.text();

    // 同じ ref_code でクリックを1回だけ数える。
    expect(dbMocks.incrementAffiliateLinkClick).toHaveBeenCalledTimes(1);
    expect(dbMocks.incrementAffiliateLinkClick).toHaveBeenCalledWith(DB, 'aff123');

    // アフィリエイトの所属 LIFF を選び、友だち追加の帰属へ ref を引き継ぐ。
    expect(html).toContain('liff.line.me/2000000000-BbCcDd');
    expect(html).toContain('ref=aff123');
    expect(html).toContain('liffId=2000000000-BbCcDd');

    // 解決済みアカウントを上書きしないよう、アフィリエイトでは main プールへ戻らない。
    expect(dbMocks.getTrafficPoolBySlug).not.toHaveBeenCalled();
  });

  it('(a2) 停止中の紹介リンクは410で止まり、クリックを増やさない', async () => {
    dbMocks.getEntryRouteByRefCode.mockResolvedValue(null);
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue({
      id: 'link-2',
      affiliate_id: 'aff-2',
      ref_code: 'paused1',
      label: null,
      line_account_id: 'acct-9',
      is_active: 0, // paused
      created_at: '2026-01-01 00:00:00',
      click_count: 5,
    });
    dbMocks.getLineAccountById.mockResolvedValue({
      id: 'acct-9',
      liff_id: '2000000000-BbCcDd',
    });

    const res = await get('/r/paused1');
    expect(res.status).toBe(410);
    const html = await res.text();
    expect(dbMocks.incrementAffiliateLinkClick).not.toHaveBeenCalled();
    expect(html).toContain('この紹介リンクは停止しています');
  });

  it('(a3) affiliate link with null line_account_id → default LIFF account', async () => {
    dbMocks.getEntryRouteByRefCode.mockResolvedValue(null);
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue({
      id: 'link-3',
      affiliate_id: 'aff-3',
      ref_code: 'nulldef',
      label: null,
      line_account_id: null, // → 既定アカウント (env.LIFF_URL)
      is_active: 1,
      created_at: '2026-01-01 00:00:00',
      click_count: 0,
    });

    const res = await get('/r/nulldef');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(dbMocks.incrementAffiliateLinkClick).toHaveBeenCalledWith(DB, 'nulldef');
    // アカウントなしでは参照を試さず、既定の LIFF を使う。
    expect(dbMocks.getLineAccountById).not.toHaveBeenCalled();
    expect(html).toContain('liff.line.me/1000000000-DefaultAA');
    expect(html).toContain('ref=nulldef');
  });

  it('(b) entry_routes ref → legacy behavior unchanged (affiliate path not consulted)', async () => {
    // 有効なプールの経路があればそれを選び、アフィリエイト側は参照しない。
    dbMocks.getEntryRouteByRefCode.mockResolvedValue({
      ref_code: 'route1',
      pool_id: 'pool-1',
    });
    dbMocks.getTrafficPoolById.mockResolvedValue({
      id: 'pool-1',
      is_active: 1,
      liff_id: null,
    });
    dbMocks.getRandomPoolAccount.mockResolvedValue({
      liff_id: '3000000000-PoolAcct',
    });

    const res = await get('/r/route1');
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).toContain('liff.line.me/3000000000-PoolAcct');
    expect(html).toContain('ref=route1');

    // 既知の流入経路はアフィリエイトの代替解決へ流さない。
    expect(dbMocks.getAffiliateLinkByRefCode).not.toHaveBeenCalled();
    expect(dbMocks.incrementAffiliateLinkClick).not.toHaveBeenCalled();
  });

  //  重大4: 転送先が設定された経路はそちらへ 302 で送る。
  // 保存はするのに読まないままだった。
  it('(d) route with redirect_url → 302 to that URL', async () => {
    dbMocks.getEntryRouteByRefCode.mockResolvedValue({
      id: 'route-1',
      ref_code: 'old',
      redirect_url: 'https://example.com/lp',
      pool_id: null,
      is_active: 1,
    });
    const res = await get('/r/old');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://example.com/lp');
  });

  it('(e) dangerous redirect_url → falls through to the landing page', async () => {
    dbMocks.getEntryRouteByRefCode.mockResolvedValue({
      id: 'route-1',
      ref_code: 'old',
      redirect_url: 'javascript:alert(1)',
      pool_id: null,
      is_active: 1,
    });
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue(null);
    dbMocks.getTrafficPoolBySlug.mockResolvedValue(null);
    const res = await get('/r/old');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('LINEで開く');
  });

  it('(c) ref in neither table → legacy default behavior unchanged', async () => {
    // 経路とアフィリエイトの両方になければ、
    // main プールの解決へ戻す。
    dbMocks.getEntryRouteByRefCode.mockResolvedValue(null);
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue(null);
    dbMocks.getTrafficPoolBySlug.mockResolvedValue(null); // no 'main' pool

    const res = await get('/r/unknown');
    expect(res.status).toBe(200);
    const html = await res.text();

    // 未知の ref はクリックとして記録しない。
    expect(dbMocks.incrementAffiliateLinkClick).not.toHaveBeenCalled();
    // main プールの代替解決も保たれることを確かめる。
    expect(dbMocks.getTrafficPoolBySlug).toHaveBeenCalledWith(DB, 'main');
    // 既定の LIFF でも ref は引き継ぐ。
    expect(html).toContain('liff.line.me/1000000000-DefaultAA');
    expect(html).toContain('ref=unknown');
  });
});
