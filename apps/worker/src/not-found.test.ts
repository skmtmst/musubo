import { describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';

// 通常の未検出応答では DB を使わないため、ここでは bot 向けの画像メタ情報経路を通さず、ハンドラ内の応答を確かめる。
vi.mock('@line-crm/db', () => ({
  // index.ts の依存解決に必要な公開名を、何もしない試験用関数で用意する。
  getLineAccounts: vi.fn().mockResolvedValue([]),
  getTrafficPoolBySlug: vi.fn(),
  getTrafficPoolById: vi.fn(),
  getRandomPoolAccount: vi.fn(),
  getPoolAccounts: vi.fn(),
  getEntryRouteByRefCode: vi.fn(),
  getStaffByApiKey: vi.fn(),
  recoverStalledBroadcasts: vi.fn(),
  recoverStuckDeliveries: vi.fn(),
}));

import { notFoundHandler } from './index.js';
import { type Env } from './worker-env.js';

function makeApp(env: Partial<Env['Bindings']>) {
  const app = new Hono<Env>();
  app.notFound(notFoundHandler);
  return (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://worker.example.com${path}`, init), env as Env['Bindings']);
}

describe('notFoundHandler — root / request', () => {
  it('returns 404 JSON when ASSETS binding is undefined (no TypeError)', async () => {
    const fetchApp = makeApp({ DB: {} as D1Database });
    const res = await fetchApp('/');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body).toEqual({ success: false, error: 'Not found' });
  });

  it('returns 404 JSON when ASSETS exists but has no fetch method', async () => {
    const fetchApp = makeApp({
      DB: {} as D1Database,
      ASSETS: {} as unknown as Fetcher,
    });
    const res = await fetchApp('/');
    expect(res.status).toBe(404);
  });

  it('delegates to ASSETS.fetch when the binding is present', async () => {
    const assets: Fetcher = {
      fetch: vi.fn().mockResolvedValue(new Response('static', { status: 200 })),
    } as unknown as Fetcher;
    const fetchApp = makeApp({ DB: {} as D1Database, ASSETS: assets });
    const res = await fetchApp('/some-spa-path');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('static');
    expect(assets.fetch).toHaveBeenCalledOnce();
  });

  it('returns JSON 404 (not ASSETS lookup) for /api/* unknown paths', async () => {
    const assets: Fetcher = {
      fetch: vi.fn().mockResolvedValue(new Response('should not be called', { status: 200 })),
    } as unknown as Fetcher;
    const fetchApp = makeApp({ DB: {} as D1Database, ASSETS: assets });
    const res = await fetchApp('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(assets.fetch).not.toHaveBeenCalled();
  });
});

describe('notFoundHandler — SPA fallback', () => {
  // アセットストアに実ファイルが無いパス (LIFF の深いルート) は 404 で返るが、
  // HTML を要求する GET ナビゲーションに限り index.html を返す。
  function makeAssets(): Fetcher {
    return {
      fetch: vi.fn(async (req: Request) => {
        const path = new URL(req.url).pathname;
        if (path === '/') return new Response('<html>index</html>', { status: 200 });
        return new Response(null, { status: 404 });
      }),
    } as unknown as Fetcher;
  }

  it('serves index.html for a deep-link GET that accepts HTML (/webinar/:slug)', async () => {
    const assets = makeAssets();
    const fetchApp = makeApp({ DB: {} as D1Database, ASSETS: assets });
    const res = await fetchApp('/webinar/harness-day2?liffId=x', {
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<html>index</html>');
    expect(assets.fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps 404 for non-HTML requests (missing asset file)', async () => {
    const assets = makeAssets();
    const fetchApp = makeApp({ DB: {} as D1Database, ASSETS: assets });
    const res = await fetchApp('/assets/missing.js', {
      headers: { accept: '*/*' },
    });
    expect(res.status).toBe(404);
    expect(assets.fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps 404 for non-GET methods even when HTML is accepted', async () => {
    const assets = makeAssets();
    const fetchApp = makeApp({ DB: {} as D1Database, ASSETS: assets });
    const res = await fetchApp('/webinar/harness-day2', {
      method: 'POST',
      headers: { accept: 'text/html' },
    });
    expect(res.status).toBe(404);
    expect(assets.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('notFoundHandler — 指紋付きのファイルは長く使い回させる', () => {
  const assets = { fetch: vi.fn(async () => new Response('x', { status: 200, headers: { 'Cache-Control': 'public, max-age=0, must-revalidate' } })) } as unknown as Fetcher;
  it('/assets/ 直下の指紋付き js・css だけ immutable にする', async () => {
    const fetchApp = makeApp({ DB: {} as D1Database, ASSETS: assets });
    expect((await fetchApp('/assets/main-DtLZm_7L.js')).headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect((await fetchApp('/assets/index-BTDI6Tzp.css')).headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect((await fetchApp('/assets/nen/rich-menu-v2.jpg')).headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate');
    expect((await fetchApp('/')).headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate');
  });
});
