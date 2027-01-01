import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { updateEntryRoute } from '@line-crm/db';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { app } from '../index.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { decodeState } from './liff-definition.js';
import { liffRoutes } from './liff.js';

const refs = ['original', 'former', 'current'];
let fixture: SqliteD1;
let env: Env['Bindings'];

beforeEach(async () => {
  fixture = createTestD1({ foreignKeys: true });
  fixture.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id,login_channel_id,login_channel_secret)
    VALUES('a','ch','店','token','secret','1000000000-Pool','2000000000','login-secret');
    INSERT INTO entry_routes(id,ref_code,name,line_account_id) VALUES('route','original','店頭','a');
    INSERT INTO traffic_pools(id,slug,name,active_account_id,created_at,updated_at) VALUES('p','pool-slug','Pool','a','now','now');
    INSERT INTO pool_accounts(id,pool_id,line_account_id,is_active,created_at) VALUES('member','p','a',1,'now');`);
  await updateEntryRoute(fixture.db, 'route', { urlSlug: 'former' });
  await updateEntryRoute(fixture.db, 'route', { urlSlug: 'current' });
  env = { DB: fixture.db, LIFF_URL: 'https://liff.line.me/1000000000-Default', LINE_CHANNEL_SECRET: 'secret', LINE_LOGIN_CHANNEL_ID: '1234567890', WORKER_URL: 'https://worker.example' } as Env['Bindings'];
});
afterEach(() => fixture.raw.close());

const get = (path: string, ua = 'Android') => app.request(`https://worker.example${path}`, { headers: { 'User-Agent': ua } }, env);

describe('公開URLの末尾と元refの互換性', () => {
  it('元の末尾・以前の末尾・現在の末尾を同じLIFFと回復ページへ案内する', async () => {
    fixture.raw.exec("UPDATE entry_routes SET pool_id='p' WHERE id='route'");
    const bodies: string[] = [];
    for (const ref of refs) {
      const response = await get(`/r/${ref}?form=f&gclid=click`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('1000000000-Pool');
      expect(html).toContain('ref=original');
      bodies.push(html);
      const help = await get(`/r/${ref}/help`);
      expect(help.status).toBe(200);
      expect(await help.text()).toContain('/r/original');
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it('グループを決めていないURLは、所属アカウントの友だち追加へ案内する', async () => {
    fixture.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('b','ch-b','別の店','token','secret','1000000000-Other');
      INSERT INTO traffic_pools(id,slug,name,active_account_id,created_at,updated_at) VALUES('main','main','Main','b','now','now');
      INSERT INTO pool_accounts(id,pool_id,line_account_id,is_active,created_at) VALUES('mb','main','b',1,'now');`);
    const own = await (await get('/r/current')).text();
    expect(own).toContain('1000000000-Pool');
    expect(own).not.toContain('1000000000-Other');
    expect(own).not.toContain('1000000000-Default');
    // 所属アカウントが main に入っている会社は、main の中で振り分ける
    fixture.raw.exec("INSERT INTO pool_accounts(id,pool_id,line_account_id,is_active,created_at) VALUES('ma','main','a',0,'now')");
    expect(await (await get('/r/current')).text()).toContain('1000000000-Other');
  });

  it('所属アカウントの友だち追加を用意できない時は、別の店へ送らない', async () => {
    fixture.raw.exec("UPDATE line_accounts SET liff_id=NULL WHERE id='a'");
    const response = await get('/r/current');
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('1000000000-');
  });

  it('プールの公開URLからも同じ元refと受け皿へ着く', async () => {
    for (const ref of refs) {
      const pool = await get(`/pool/pool-slug?ref=${ref}&form=f`);
      expect(pool.status).toBe(302);
      const loginUrl = new URL(pool.headers.get('Location')!);
      const login = await get(loginUrl.pathname + loginUrl.search);
      expect(login.status).toBe(302);
      const landing = new URL(login.headers.get('Location')!, 'https://worker.example');
      expect(landing.pathname).toBe('/r/original');
      expect(landing.searchParams.get('pool')).toBe('pool-slug');
      expect(landing.searchParams.get('form')).toBe('f');
      const result = await get(landing.pathname + landing.search);
      expect(result.status).toBe(200);
      expect(await result.text()).toContain('1000000000-Pool');
    }
  });

  it('停止中はどの末尾でも410。転送先があるときは同じURLへ送る', async () => {
    fixture.raw.exec("UPDATE entry_routes SET redirect_url='https://example.org/next' WHERE id='route'");
    for (const ref of refs) {
      const result = await get(`/r/${ref}`);
      expect(result.status).toBe(302);
      expect(result.headers.get('Location')).toBe('https://example.org/next');
    }
    fixture.raw.exec("UPDATE entry_routes SET is_active=0 WHERE id='route'");
    for (const ref of refs) {
      for (const path of [`/r/${ref}`, `/r/${ref}/help`, `/auth/line?ref=${ref}`, `/auth/oauth?ref=${ref}`]) {
        const response = await get(path);
        expect(response.status).toBe(410);
        expect(await response.text()).toContain('このページは利用できません');
      }
    }
  });

  it('OAuth開始時の署名済みstateとモバイル移動先には元refが入る', async () => {
    for (const ref of refs) {
      const line = await get(`/auth/line?ref=${ref}`);
      expect(line.status).toBe(302);
      expect(line.headers.get('Location')).toBe('/r/original');
      const oauth = await get(`/auth/oauth?ref=${ref}`);
      expect(oauth.status).toBe(302);
      const location = new URL(oauth.headers.get('Location')!);
      const payload = location.searchParams.get('state')!.split('.')[0]!;
      const envelope = JSON.parse(decodeState(payload));
      expect(JSON.parse(envelope.data).ref).toBe('original');
    }
  });

  it('署名付きフォーム移動URLにも同じ元refを引き継ぐ', async () => {
    const client = new Hono<Env>();
    client.use('*', async (c, next) => {
      c.set('staff', { id: 'owner', name: 'Owner', role: 'owner', readOnly: false, tenantId: DEFAULT_TENANT_ID } as AuthenticatedStaff);
      await next();
    });
    client.route('/', liffRoutes);
    for (const ref of refs) {
      const response = await client.request('https://worker.example/api/links/wrap', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.org/form', ref }),
      }, env);
      expect(response.status).toBe(200);
      const result = await response.json() as { data: { url: string } };
      const url = new URL(result.data.url);
      expect(url.searchParams.get('ref')).toBe('original');
      expect(url.searchParams.get('redirect')).toBe('https://example.org/form');
      expect(url.searchParams.get('redirectProof')).toBeTruthy();
    }
  });

  it('クーポン経路ではどの末尾も所属LIFFと元のcouponRefを使う', async () => {
    fixture.raw.exec(`INSERT INTO broadcast_message_assets(id,line_account_id,kind,name,payload_json,published_version,created_at,updated_at)
      VALUES('c','a','coupon','Coupon','{}',1,'now','now');
      UPDATE entry_routes SET coupon_enabled=1,coupon_asset_id='c' WHERE id='route';`);
    for (const ref of refs) {
      const response = await get(`/r/${ref}`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('1000000000-Pool');
      expect(html).toContain('couponRef=original');
    }
  });
});
