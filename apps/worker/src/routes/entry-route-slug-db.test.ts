import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAffiliateLink, createEntryRoute, createTrafficPool, createTrackedLink, deleteEntryRoute, deleteUncommittedLineAccount, purgeTablesChildFirst, entryRouteSlugAvailability, getEntryRouteById, resolveEntryRouteRef, updateEntryRoute } from '@line-crm/db';
import { createTestD1 } from '../test-utils/d1-sqlite.js';

describe('URL末尾の名前空間と同時書き込み', () => {
  it('旧末尾も予約し、旧表・計測リンク・プール・他の経路と衝突させない', async () => {
    const f = createTestD1({ foreignKeys: true });
    try {
      f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','ch','店','token','secret');
        INSERT INTO entry_routes(id,ref_code,name,line_account_id) VALUES('r','original','Route','a'),('other','other-ref','Other','a');
        INSERT INTO affiliates(id,code,name,line_account_id) VALUES('af','affiliate','紹介者','a');
        INSERT INTO affiliate_links(id,affiliate_id,ref_code,created_at,line_account_id) VALUES('af-link','af','affiliate-ref','now','a');
        INSERT INTO tracked_links(id,name,original_url) VALUES('tracked-ref','Tracked','https://example.org');
        INSERT INTO traffic_pools(id,slug,name,active_account_id,created_at,updated_at) VALUES('pool','pool-ref','Pool','a','now','now');
        INSERT INTO ref_tracking(id,ref_code,created_at) VALUES('external','external-ref','now');`);
      const route = (await getEntryRouteById(f.db, 'r'))!;
      for (const slug of ['other-ref','affiliate-ref','tracked-ref','pool-ref','external-ref','main','xh:private']) {
        expect(await entryRouteSlugAvailability(f.db, route, slug)).toEqual({ available: false, reason: 'taken' });
      }
      for (const slug of ['other-ref','affiliate-ref','tracked-ref','pool-ref','external-ref']) {
        await expect(updateEntryRoute(f.db, 'r', { urlSlug: slug, name: 'uncommitted', genre: 'uncommitted genre' })).rejects.toThrow('ENTRY_ROUTE_SLUG_TAKEN');
      }
      expect(await getEntryRouteById(f.db, 'r')).toMatchObject({ name: 'Route', url_slug: 'original', updated_at: route.updated_at });
      expect(f.raw.prepare("SELECT id FROM entry_route_genres WHERE name='uncommitted genre'").get()).toBeUndefined();
      await updateEntryRoute(f.db, 'r', { urlSlug: 'former' });
      await updateEntryRoute(f.db, 'r', { urlSlug: 'current' });
      await updateEntryRoute(f.db, 'r', { urlSlug: 'former' });
      expect((await getEntryRouteById(f.db, 'r'))?.url_slug).toBe('former');
      await updateEntryRoute(f.db, 'r', { urlSlug: 'original' });
      expect((await getEntryRouteById(f.db, 'r'))?.url_slug).toBe('original');
      await updateEntryRoute(f.db, 'r', { urlSlug: 'current' });
      await expect(createEntryRoute(f.db, { refCode: 'former', name: 'collision' })).rejects.toThrow('ENTRY_ROUTE_SLUG_TAKEN');
      await expect(createTrafficPool(f.db, { slug: 'current', name: 'collision', activeAccountId: 'a' })).rejects.toThrow(/traffic_pools.slug/);
      const slugs = ['former', 'fresh-affiliate'];
      const created = await createAffiliateLink(f.db, { affiliateId: 'af' }, () => slugs.shift()!);
      expect(created.ref_code).toBe('fresh-affiliate');
      const reservedId = '00000000-0000-4000-8000-000000000001';
      const freeId = '00000000-0000-4000-8000-000000000002';
      await updateEntryRoute(f.db, 'r', { urlSlug: reservedId });
      const random = vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(reservedId).mockReturnValueOnce(freeId);
      try {
        expect((await createTrackedLink(f.db, { name: 'Tracked', originalUrl: 'https://example.org' })).id).toBe(freeId);
      } finally { random.mockRestore(); }
      for (const slug of ['original','former','current']) expect(await resolveEntryRouteRef(f.db, slug)).toBe('original');
      expect(await deleteEntryRoute(f.db, 'r', 'Route')).toBe('deleted');
      expect(f.raw.prepare("SELECT COUNT(*) n FROM entry_route_slugs WHERE entry_route_id='r'").get()).toEqual({ n: 0 });
      expect(await resolveEntryRouteRef(f.db, 'former')).toBe('former');
      expect(f.raw.pragma('foreign_key_check')).toEqual([]);
    } finally { f.raw.close(); }
  });

  it('読み取りと書き込みの間に版が進むと、名前・ジャンル・末尾をまとめてロールバックする', async () => {
    const f = createTestD1({ foreignKeys: true });
    try {
      f.raw.exec("INSERT INTO entry_routes(id,ref_code,name) VALUES('r','original','Route')");
      await updateEntryRoute(f.db, 'r', { urlSlug: 'former' });
      const before = (await getEntryRouteById(f.db, 'r'))!;
      const realBatch = f.db.batch.bind(f.db);
      // 版を読んだ直後に別の保存が確定する順序を作る。
      const batch = vi.spyOn(f.db, 'batch').mockImplementationOnce(async (statements) => {
        f.raw.exec("UPDATE entry_routes SET name='先の保存',updated_at='newer' WHERE id='r'");
        return realBatch(statements);
      });
      await expect(updateEntryRoute(f.db, 'r', {
        urlSlug: 'current', name: '後の保存', genre: 'after', expectedUpdatedAt: before.updated_at,
      })).rejects.toThrow('ENTRY_ROUTE_VERSION_CONFLICT');
      expect(batch).toHaveBeenCalledTimes(1);
      batch.mockRestore();
      expect(await getEntryRouteById(f.db, 'r')).toMatchObject({ name: '先の保存', updated_at: 'newer', genre: before.genre, url_slug: 'former' });
      expect(f.raw.prepare("SELECT slug,is_current FROM entry_route_slugs WHERE entry_route_id='r'").all()).toEqual([{ slug: 'former', is_current: 1 }]);
      expect(f.raw.prepare("SELECT id FROM entry_route_genres WHERE name='after'").get()).toBeUndefined();
    } finally { f.raw.close(); }
  });

  it('別の接続が同時に同じ末尾を取ろうとしても一方だけ成功する', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'route-slug-race-'));
    const file = join(dir, 'db.sqlite');
    const first = createTestD1({ file, foreignKeys: true });
    const second = createTestD1({ file, attach: true, foreignKeys: true });
    try {
      first.raw.exec("INSERT INTO entry_routes(id,ref_code,name) VALUES('one','one-ref','One'),('two','two-ref','Two')");
      const results = await Promise.allSettled([
        updateEntryRoute(first.db, 'one', { urlSlug: 'same', name: 'one saved' }),
        updateEntryRoute(second.db, 'two', { urlSlug: 'same', name: 'two saved' }),
      ]);
      expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1);
      const loser = results[0].status === 'rejected' ? 'one' : 'two';
      expect(results.find(x => x.status === 'rejected')).toMatchObject({ reason: expect.objectContaining({ message: 'ENTRY_ROUTE_SLUG_TAKEN' }) });
      expect(first.raw.prepare('SELECT COUNT(*) n FROM entry_route_slugs WHERE slug=?').get('same')).toEqual({ n: 1 });
      expect((await getEntryRouteById(first.db, loser))?.name).toBe(loser === 'one' ? 'One' : 'Two');
      const cross = await Promise.allSettled([
        updateEntryRoute(first.db, 'one', { urlSlug: 'cross' }),
        createEntryRoute(second.db, { refCode: 'cross', name: 'Cross' }),
      ]);
      expect(cross.filter(x => x.status === 'fulfilled')).toHaveLength(1);
      expect(first.raw.prepare("SELECT (SELECT COUNT(*) FROM entry_routes WHERE ref_code='cross')+(SELECT COUNT(*) FROM entry_route_slugs WHERE slug='cross') n").get()).toEqual({ n: 1 });
    } finally {
      second.raw.close(); first.raw.close(); rmSync(dir, { recursive: true, force: true });
    }
  });

  it('アカウント作成の後片付けで末尾も消え、保持期限の消去順は子が先になる', async () => {
    const f = createTestD1({ foreignKeys: true });
    try {
      f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','ch','店','token','secret');
        INSERT INTO entry_routes(id,ref_code,name,line_account_id) VALUES('r','original','Route','a');`);
      await updateEntryRoute(f.db, 'r', { urlSlug: 'former' });
      await deleteUncommittedLineAccount(f.db, 'a');
      expect(f.raw.prepare("SELECT id FROM line_accounts WHERE id='a'").get()).toBeUndefined();
      expect(f.raw.prepare("SELECT slug FROM entry_route_slugs WHERE entry_route_id='r'").all()).toEqual([]);
      const order = purgeTablesChildFirst();
      expect(order.indexOf('entry_route_slugs')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('entry_route_slugs')).toBeLessThan(order.indexOf('entry_routes'));
      expect(f.raw.pragma('foreign_key_check')).toEqual([]);
    } finally { f.raw.close(); }
  });

});
