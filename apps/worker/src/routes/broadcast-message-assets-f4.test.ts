import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { getBroadcastMessageAsset } from '@line-crm/db';
import { convertBroadcastAsset } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

vi.mock('../services/account-access.js', () => ({
  canAccessAllLineAccounts: vi.fn().mockResolvedValue(true),
  getVisibleLineAccountScope: vi.fn().mockResolvedValue({
    allowedAccountIds: ['account-1'],
    canSeeUnassigned: true,
  }),
}));

vi.mock('../features/broadcasts/broadcast-media-storage.js', () => ({
  storeBroadcastMedia: vi.fn(),
}));
// 保存・公開の実SQLを検査する。画像変換の外部サービスは別の試験で守る。
vi.mock('../services/imagemap-images.js', () => ({
  IMAGEMAP_WIDTHS: [240,300,460,700,1040],
  prepareImagemapImages: async (_env: unknown, payload: unknown) => payload,
}));
vi.mock('../services/file-scan.js', () => ({
  builtinFileScan: vi.fn(() => ({ verdict: 'clean' })),
  checkKeyGate: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('./file-scan.js', () => ({
  ensureFileScanForUpload: vi.fn(async () => undefined),
}));

import { broadcastMessageAssets } from './broadcast-message-assets.js';

function app() {
  const hono = new Hono<Env>();
  hono.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: 'Owner', role: 'owner', readOnly: false });
    await next();
  });
  hono.route('/', broadcastMessageAssets);
  return hono;
}

let store: SqliteD1;
let bindings: Env['Bindings'];

const COUPON = { startsAt:'2026-01-01T00:00',endsAt:'2027-01-01T00:00', title: '見本クーポン', description: '10%お得', actionUrl: 'https://example.com/' };

beforeEach(() => {
  store = createTestD1();
  bindings = { DB: store.db } as Env['Bindings'];
  store.raw.exec(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES ('account-1', 'channel-account-1', 'A1', 'token', 'secret', 1, 'tenant-1'),
             ('account-2', 'channel-account-2', 'A2', 'token', 'secret', 1, 'tenant-1');
    INSERT INTO broadcast_asset_folders (id, line_account_id, name, display_order, created_at, updated_at)
      VALUES ('folder-1', 'account-1', '素材置き場', 0, '2026-10-02T00:00:00+09:00', '2026-10-02T00:00:00+09:00'),
             ('folder-out', 'account-2', '別', 0, '2026-10-02T00:00:00+09:00', '2026-10-02T00:00:00+09:00');`);
});

async function createAsset(body: Record<string, unknown>) {
  return app().request('/api/broadcast-message-assets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, bindings);
}

describe('F4 素材の公開・下書き・版', () => {
  it('リッチメッセージのpostbackは保存HTTPで400になり、下書きも作らない', async () => {
    const res = await createAsset({
      lineAccountId: 'account-1', kind: 'rich_message', name: '押したら',
      payload: {
        imageUrl: 'https://example.com/image.jpg', baseUrl: 'https://example.com/map',
        baseSize: { width: 1040, height: 1040 },
        tapAreas: [{ x: 0, y: 0, width: 100, height: 100, actionType: 'postback', data: 'action' }],
      },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, error: expect.stringContaining('postback') });
    expect(store.raw.prepare('SELECT count(*) AS n FROM broadcast_message_assets').get()).toEqual({ n: 0 });
  });

  it('名前だけのクーポンは下書き保存・複製・編集でき、配信候補と公開からは外れる', async () => {
    const created = await createAsset({
      lineAccountId: 'account-1', kind: 'coupon', name: '名前だけ', payload: {},
    });
    expect(created.status).toBe(201);
    const { data } = await created.json() as { data: { id: string; payload: Record<string, unknown> } };
    const id = data.id;
    expect(data).toMatchObject({ status: 'draft', publishedVersion: 0, payload: { assetId: id } });
    const copy = await createAsset({ lineAccountId: 'account-1', kind: 'coupon', name: '複製', payload: data.payload });
    expect(copy.status).toBe(201);
    const { data: copied } = await copy.json() as { data: { id: string; payload: Record<string, unknown> } };
    expect(copied.id).not.toBe(id);
    expect(copied.payload.assetId).toBe(copied.id);

    const put = (name: string, payload: Record<string, unknown>) => app().request(`/api/broadcast-message-assets/${id}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, payload }),
    }, bindings);
    const publish = (expectedVersion: number, expectedDraftRevision: number, key: string = crypto.randomUUID()) => app().request(`/api/broadcast-message-assets/${id}/publish`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ expectedVersion, expectedDraftRevision }),
    }, bindings);
    const list = async (query: string) => {
      const response = await app().request(`/api/broadcast-message-assets?${query}`, {}, bindings);
      expect(response.status).toBe(200);
      return (await response.json() as { data: Array<{ id: string; payload: Record<string, unknown> }> }).data;
    };
    const partial = { description: '', startsAt: '', endsAt: '', couponType: 'discount', discount: { mode: 'amount', amountYen: null } };
    const saved = await put('編集中', partial);
    expect(saved.status).toBe(200);
    const management = await list('kind=coupon');
    expect(management.find(row => row.id === id)).toMatchObject({ name: '編集中', payload: partial });
    expect(await list('kind=coupon&deliverable=1')).toEqual([]);
    const rejected = await publish(0, 2);
    expect(rejected.status).toBe(422);
    expect((await getBroadcastMessageAsset(store.db, id))?.published_version).toBe(0);
    expect(convertBroadcastAsset('coupon', '名前だけ', { assetId: id, ...partial }).ok).toBe(false);

    expect((await createAsset({ lineAccountId: 'account-1', kind: 'rich_message', name: '画像の下書き', payload: { imageUrl: 'https://example.com/image.jpg' } })).status).toBe(201);
    expect(await list('deliverable=1')).toEqual([expect.objectContaining({ kind: 'rich_message', status: 'draft' })]);
    expect((await put('完成', COUPON)).status).toBe(200);
    const firstPublishKey = crypto.randomUUID();
    expect((await publish(0, 3, firstPublishKey)).status).toBe(200);
    expect(await list('kind=coupon&deliverable=1')).toEqual([expect.objectContaining({ id, payload: { ...COUPON, assetId: id }, status: 'published' })]);

    expect((await put('編集中', partial)).status).toBe(200);
    const invalidRepublish = await publish(1, 1);
    expect(invalidRepublish.status).toBe(422);
    const replay = await publish(0, 3, firstPublishKey);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ data: { replayed: true, publishedVersion: 1, payload: COUPON } });
    expect((await getBroadcastMessageAsset(store.db, id))?.published_version).toBe(1);
    expect((await list('kind=coupon')).find(row => row.id === id)).toMatchObject({ payload: partial });
    expect(await list('kind=coupon&deliverable=1')).toEqual([expect.objectContaining({
      id, status: 'published_with_draft', payload: { ...COUPON, assetId: id }, publishedPayload: COUPON,
    })]);
    const allCandidates = await list('deliverable=1');
    expect(allCandidates.map(row => row.id)).toContain(id);
    expect(allCandidates.map(row => row.id)).not.toContain(copied.id);
    expect(convertBroadcastAsset('coupon', '完成', allCandidates.find(row => row.id === id)!.payload).ok).toBe(true);
  });

  it.each([
    { description: [] }, { startsAt: 123 }, { startsAt: 'invalid' },
    { maxUsesPerFriend: 1.5 }, { maxUsesPerFriend: 0 }, { imageUrl: 'http://example.com/image.jpg' },
    { lottery: true }, { lottery: 'false' }, { couponType: 'unknown' },
    { discount: { mode: 'amount', amountYen: '500' } }, { code: [] },
  ])('クーポン下書きでも壊れた値は保存しない %j', async (payload) => {
    const response = await createAsset({ lineAccountId: 'account-1', kind: 'coupon', name: '未完成', payload });
    expect(response.status).toBe(400);
    expect(store.raw.prepare('SELECT count(*) AS n FROM broadcast_message_assets').get()).toEqual({ n: 0 });
  });

  it('中身が揃った未公開素材も候補から外し、管理一覧には残す', async () => {
    const created = await createAsset({ lineAccountId: 'account-1', kind: 'coupon', name: 'まだ公開していない', payload: COUPON });
    expect(created.status).toBe(201);
    const candidate = await app().request('/api/broadcast-message-assets?deliverable=1', {}, bindings);
    expect(await candidate.json()).toMatchObject({ data: [] });
    const management = await app().request('/api/broadcast-message-assets', {}, bindings);
    expect(await management.json()).toMatchObject({ data: [{ name: 'まだ公開していない', status: 'draft' }] });
  });

  it('新規は未公開の下書きで始まる', async () => {
    const res = await createAsset({
      lineAccountId: 'account-1', kind: 'coupon', name: '新しい素材', payload: COUPON, folderId: 'folder-1',
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { data: { status: string; publishedVersion: number; draftRevision: number; hasDraft: boolean; folderId: string } };
    expect(body.data.status).toBe('draft');
    expect(body.data.publishedVersion).toBe(0);
    expect(body.data.draftRevision).toBe(1);
    expect(body.data.hasDraft).toBe(true);
    expect(body.data.folderId).toBe('folder-1');
  });

  it('PUTは公開版を変えず下書きだけ進める（旧callerは下書きを読む）', async () => {
    const created = await (await createAsset({
      lineAccountId: 'account-1', kind: 'coupon', name: '素材', payload: COUPON,
    })).json() as { data: { id: string } };
    const id = created.data.id;
    const firstPublish = await app().request(`/api/broadcast-message-assets/${id}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'publish-key-0001' },
      body: JSON.stringify({ expectedVersion: 0, expectedDraftRevision: 1 }),
    }, bindings);
    expect(firstPublish.status).toBe(200);
    const putRes = await app().request(`/api/broadcast-message-assets/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '素材', payload: { ...COUPON, title: '編集中' } }),
    }, bindings);
    expect(putRes.status).toBe(200);
    const putBody = await putRes.json() as { data: { payload: { title: string }; publishedPayload: { title: string }; publishedVersion: number; hasDraft: boolean } };
    expect(putBody.data.payload.title).toBe('編集中');
    expect(putBody.data.publishedPayload.title).toBe('見本クーポン');
    expect(putBody.data.publishedVersion).toBe(1);
    expect(putBody.data.hasDraft).toBe(true);
  });

  it('同じ版の2公開は勝者1・敗者409、同じ確認キーの再送は同じ結果', async () => {
    const created = await (await createAsset({
      lineAccountId: 'account-1', kind: 'coupon', name: '素材', payload: COUPON,
    })).json() as { data: { id: string } };
    const id = created.data.id;
    const first = await app().request(`/api/broadcast-message-assets/${id}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'publish-key-0002' },
      body: JSON.stringify({ expectedVersion: 0, expectedDraftRevision: 1 }),
    }, bindings);
    expect(first.status).toBe(200);
    const replay = await app().request(`/api/broadcast-message-assets/${id}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'publish-key-0002' },
      body: JSON.stringify({ expectedVersion: 0, expectedDraftRevision: 1 }),
    }, bindings);
    expect(replay.status).toBe(200);
    expect((await replay.json() as { data: { replayed: boolean } }).data.replayed).toBe(true);
    const loser = await app().request(`/api/broadcast-message-assets/${id}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'publish-key-0003' },
      body: JSON.stringify({ expectedVersion: 0, expectedDraftRevision: 1 }),
    }, bindings);
    expect(loser.status).toBe(409);
  });

  it('版履歴は新しい版から返す', async () => {
    const created = await (await createAsset({
      lineAccountId: 'account-1', kind: 'coupon', name: '素材', payload: COUPON,
    })).json() as { data: { id: string } };
    const id = created.data.id;
    await app().request(`/api/broadcast-message-assets/${id}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'publish-key-0004' },
      body: JSON.stringify({ expectedVersion: 0, expectedDraftRevision: 1 }),
    }, bindings);
    const res = await app().request(`/api/broadcast-message-assets/${id}/versions`, {}, bindings);
    expect(res.status).toBe(200);
    const body = await res.json() as { data: Array<{ versionNumber: number }> };
    expect(body.data.map((v) => v.versionNumber)).toEqual([1]);
  });

  it('外アカウント・不明folderを拒否する', async () => {
    const badFolder = await createAsset({
      lineAccountId: 'account-1', kind: 'coupon', name: '素材', payload: COUPON, folderId: 'folder-out',
    });
    expect(badFolder.status).toBe(422);
    const missing = await createAsset({
      lineAccountId: 'account-1', kind: 'coupon', name: '素材', payload: COUPON, folderId: 'no-such-folder',
    });
    expect(missing.status).toBe(422);
  });

  it('置き場の一覧と作成ができる', async () => {
    const created = await app().request('/api/broadcast-message-assets/folders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lineAccountId: 'account-1', name: '新しい置き場' }),
    }, bindings);
    expect(created.status).toBe(201);
    const list = await app().request('/api/broadcast-message-assets/folders?lineAccountId=account-1', {}, bindings);
    expect(list.status).toBe(200);
    const body = await list.json() as { data: Array<{ id: string; name: string; lineAccountId: string }> };
    expect(body.data.map((f) => f.name)).toContain('新しい置き場');
    expect(body.data.map((f) => f.name)).toContain('素材置き場');
  });

  it('PUTの古い期待版は409で、名前・置き場・本文すべて不変', async () => {
    const created = await (await createAsset({
      lineAccountId: 'account-1', kind: 'coupon', name: '素材', payload: COUPON, folderId: 'folder-1',
    })).json() as { data: { id: string } };
    const id = created.data.id;
    const winner = await app().request(`/api/broadcast-message-assets/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '勝者', payload: { ...COUPON, title: '勝者案' } }),
    }, bindings);
    expect(winner.status).toBe(200);
    const stale = await app().request(`/api/broadcast-message-assets/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '負け', payload: { ...COUPON, title: '負け案' }, folderId: null,
        expectedVersion: 0, expectedDraftRevision: 1,
      }),
    }, bindings);
    expect(stale.status).toBe(409);
    const row = await getBroadcastMessageAsset(store.db, id);
    expect(row!.name).toBe('勝者');
    expect(row!.folder_id).toBe('folder-1');
    expect(JSON.parse(row!.draft_payload_json!)).toEqual({ ...COUPON, title: '勝者案' });
    expect(row!.payload_json).toContain('見本クーポン');
  });

  it('一覧とcountsは同じ絞り込み母集団になる', async () => {
    await createAsset({ lineAccountId: 'account-1', kind: 'coupon', name: '下書き', payload: COUPON });
    const list = await app().request('/api/broadcast-message-assets?status=draft', {}, bindings);
    const listBody = await list.json() as { data: Array<unknown> };
    const counts = await app().request('/api/broadcast-message-assets/counts?status=draft', {}, bindings);
    const countsBody = await counts.json() as { data: Record<string, number> };
    const total = Object.values(countsBody.data).reduce((a, b) => a + b, 0);
    expect(total).toBe(listBody.data.length);
  });
});

describe('押下の追加処理の保存HTTP', () => {
  it('リッチのテキストにもタグ・合計点を保存し、公開した版に保持する', async () => {
    store.raw.exec(`INSERT INTO tenants(id,name) VALUES ('tenant-1','Tenant');
      INSERT INTO tags(id,name,line_account_id) VALUES ('tag-own','興味','account-1');`);
    const payload={imageUrl:'https://example.test/map/1040',baseUrl:'https://example.test/map',baseSize:{width:1040,height:520},tapAreas:[{x:0,y:0,width:100,height:100,actionType:'message',text:'予約したい',tapExtras:{tagIds:['tag-own'],scoreChange:10}}]};
    const response=await createAsset({lineAccountId:'account-1',kind:'rich_message',name:'予約案内',payload});
    expect(response.status).toBe(201);
    const body=await response.json() as {data:{id:string;payload:unknown}};
    expect(body.data.payload).toMatchObject(payload);
    const published=await app().request(`/api/broadcast-message-assets/${body.data.id}/publish`,{method:'POST',headers:{'content-type':'application/json','Idempotency-Key':'publish-rich-text-extras'},body:JSON.stringify({expectedVersion:0,expectedDraftRevision:1})},bindings);
    expect(published.status).toBe(200);
    const saved=await getBroadcastMessageAsset(store.db,body.data.id);
    expect(JSON.parse(saved!.payload_json)).toEqual(payload);
    expect(saved!.published_version).toBe(1);
  });

  it('タグ・加点を保存して読み戻し、別店と小数の更新は元の下書きを変えない', async () => {
    store.raw.exec(`INSERT INTO tenants(id,name) VALUES ('tenant-1','Tenant');
      INSERT INTO tags(id,name,line_account_id) VALUES ('tag-own','興味','account-1'),('tag-out','別店','account-2');`);
    const payload={...COUPON,tapExtras:{tagIds:['tag-own'],scoreChange:10}};
    const response=await createAsset({lineAccountId:'account-1',kind:'coupon',name:'追加処理',payload});
    expect(response.status).toBe(201);
    const body=await response.json() as {data:{id:string;payload:unknown}};
    expect(body.data.payload).toMatchObject(payload);
    const loaded=await app().request('/api/broadcast-message-assets?lineAccountId=account-1',{},bindings);
    expect(await loaded.json()).toMatchObject({data:[{payload}]});
    for (const tapExtras of [{tagIds:['tag-out'],scoreChange:10},{tagIds:['tag-own'],scoreChange:1.5}]) {
      const rejected=await app().request(`/api/broadcast-message-assets/${body.data.id}`,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({name:'更新',payload:{...COUPON,tapExtras}})},bindings);
      expect(rejected.status).toBe(422);
      expect(await rejected.json()).toMatchObject({code:'TAP_EXTRA_INVALID',field:'tapExtras'});
    }
    const after=await app().request('/api/broadcast-message-assets?lineAccountId=account-1',{},bindings);
    expect(await after.json()).toMatchObject({data:[{payload}]});
  });
});

it('クーポンの割引・条件・コード・ガイドは保存・公開・再編集でも欠けず、旧公開版を変えない', async () => {
  const payload = {
    ...COUPON, couponType: 'discount', discount: { mode: 'price', beforeYen: 1000, afterYen: 500 },
    conditions: '1,000円以上のお支払いで利用可能', code: { text: 'WELCOME500' },
    instructions: 'スタッフに提示してください。\n利用前にご確認ください。',
    maxUsesPerFriend: 3, legacyNote: '既存の追加情報',
  };
  const createdResponse = await createAsset({ lineAccountId: 'account-1', kind: 'coupon', name: '値引き券', payload });
  expect(createdResponse.status).toBe(201);
  const created = await createdResponse.json() as { data: { id: string } };
  const id = created.data.id;
  const first = await app().request(`/api/broadcast-message-assets/${id}/publish`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'coupon-fields-publish-1' },
    body: JSON.stringify({ expectedVersion: 0, expectedDraftRevision: 1 }),
  }, bindings);
  expect(first.status).toBe(200);
  const original = await getBroadcastMessageAsset(store.db, id);
  expect(JSON.parse(original!.payload_json)).toEqual(payload);
  const edited = { ...payload, discount: { mode: 'percent', percent: 20 }, code: null };
  const saved = await app().request(`/api/broadcast-message-assets/${id}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '値引き券', payload: edited }),
  }, bindings);
  expect(saved.status).toBe(200);
  const read = await app().request('/api/broadcast-message-assets?lineAccountId=account-1&kind=coupon', {}, bindings);
  expect(read.status).toBe(200);
  const listed = await read.json() as { data: Array<{ id: string; payload: Record<string, unknown>; publishedPayload: Record<string, unknown> }> };
  expect(listed.data.find(row => row.id === id)).toMatchObject({ payload: edited, publishedPayload: payload });
  const row = await getBroadcastMessageAsset(store.db, id);
  expect(JSON.parse(row!.draft_payload_json!)).toEqual(edited);
  expect(JSON.parse(row!.payload_json)).toEqual(payload);
  const second = await app().request(`/api/broadcast-message-assets/${id}/publish`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'coupon-fields-publish-2' },
    body: JSON.stringify({ expectedVersion: 1, expectedDraftRevision: row!.draft_revision }),
  }, bindings);
  expect(second.status).toBe(200);
  const republished = await getBroadcastMessageAsset(store.db, id);
  expect(JSON.parse(republished!.payload_json)).toEqual(edited);
  expect(republished!.draft_payload_json).toBeNull();
  expect(republished!.published_version).toBe(2);
  const delivered = convertBroadcastAsset('coupon', '値引き券', { ...JSON.parse(republished!.payload_json), assetId: id });
  expect(delivered.ok).toBe(true);
  if (!delivered.ok) throw new Error(delivered.error);
  expect(delivered.message.messageContent).toContain('20%引き');
  expect(delivered.message.messageContent).not.toContain('WELCOME500');
  const publishedList = await app().request('/api/broadcast-message-assets?lineAccountId=account-1&kind=coupon', {}, bindings);
  expect(publishedList.status).toBe(200);
  const publishedBody = await publishedList.json() as { data: Array<{ id: string; publishedPayload: Record<string, unknown> }> };
  expect(publishedBody.data.find(asset => asset.id === id)?.publishedPayload).toEqual(edited);
  const versions = store.raw.prepare('SELECT payload_json FROM broadcast_asset_versions WHERE asset_id = ? ORDER BY version_number').all(id) as Array<{ payload_json: string }>;
  expect(versions.map(version => JSON.parse(version.payload_json))).toEqual([payload, edited]);
});
