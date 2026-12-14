import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { getTemplateById } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

/** 下書き保存から公開まで実 DB で検証し、公開操作まで送信側の live 列が変わらないことを確かめる。 */

const accountAccess = vi.hoisted(() => ({
  canAccessAllLineAccounts: vi.fn(),
  getVisibleLineAccountScope: vi.fn(),
}));
vi.mock('../services/account-access.js', () => accountAccess);

import { templates } from './templates.js';

function app() {
  const hono = new Hono<Env>();
  hono.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: 'Owner', role: 'owner', readOnly: false });
    await next();
  });
  hono.route('/', templates);
  return hono;
}

async function json(method: string, path: string, body: unknown, key?: string, db = store.db) {
  // 読みたての編集画面から保存する経路を試す。古い版を試す場合は、本文に明示した版を優先する。
  if (method === 'PUT' && path.startsWith('/api/templates/')) {
    const row = store.raw.prepare('SELECT published_version, draft_revision FROM templates WHERE id=?').get(path.split('/').at(-1)) as {published_version:number;draft_revision:number} | undefined;
    if (row) body = { expectedVersion: row.published_version, expectedDraftRevision: row.draft_revision, ...body as Record<string, unknown> };
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key) headers['Idempotency-Key'] = key;
  return app().request(path, {
    method,
    headers,
    body: JSON.stringify(body),
  }, { DB: db } as Env['Bindings']);
}

let store: SqliteD1;

beforeEach(() => {
  vi.clearAllMocks();
  accountAccess.canAccessAllLineAccounts.mockResolvedValue(true);
  accountAccess.getVisibleLineAccountScope.mockResolvedValue({
    allowedAccountIds: ['account-1'],
    canSeeUnassigned: false,
  });
  store = createTestD1();
});

async function createTemplateOnDb(accountId = 'account-1'): Promise<string> {
  const response = await json('POST', '/api/templates', {
    accountId,
    name: 'あいさつ',
    messageType: 'text',
    messageContent: '最初の本文',
  });
  expect(response.status).toBe(201);
  const body = await response.json() as { data: { id: string } };
  return body.data.id;
}

describe('実DB: 新規は未公開で始まり、初回公開で版1になる', () => {
  it('作成→未公開→公開の順で版が進む', async () => {
    const created = await json('POST', '/api/templates', {
      accountId: 'account-1',
      name: 'あいさつ',
      messageType: 'text',
      messageContent: '最初の本文',
    });
    const createdBody = (await created.json()) as { data: { id: string } };
    expect(createdBody).toMatchObject({
      success: true,
      data: { publishedVersion: 0, publishedAt: null, hasDraft: true, draftRevision: 1 },
    });
    expect(typeof createdBody.data.id).toBe('string');
  });

  it('PUT→公開の順で live 列が切り替わり、版が進む', async () => {
    const id = await createTemplateOnDb();

    const saved = await json('PUT', `/api/templates/${id}`, { messageContent: '編集中の本文' });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      success: true,
      data: {
        messageContent: '編集中の本文',
        hasDraft: true,
        publishedVersion: 0,
        published: { messageContent: '最初の本文' },
      },
    });

    // 送信側が読む live 列は公開版のまま。
    const before = await getTemplateById(store.db, id);
    expect(before?.message_content).toBe('最初の本文');
    expect(before?.published_version).toBe(0);

    const published = await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 0, expectedDraftRevision: 2 }, 'e2e-key-0001');
    expect(published.status).toBe(200);
    expect(await published.json()).toMatchObject({
      success: true,
      data: {
        messageContent: '編集中の本文',
        publishedVersion: 1,
        published: true,
        replayed: false,
        hasDraft: false,
      },
    });

    const after = await getTemplateById(store.db, id);
    expect(after?.message_content).toBe('編集中の本文');
    expect(after?.published_version).toBe(1);

    // 同じ確認キーの再試行は同じ版を返す。
    const replayed = await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 1, expectedDraftRevision: 0 }, 'e2e-key-0001');
    expect(await replayed.json()).toMatchObject({
      success: true,
      data: { publishedVersion: 1, published: false, replayed: true },
    });
  });

  it('別アカウントの公開は存在しないものとして返す', async () => {
    const id = await createTemplateOnDb();
    accountAccess.canAccessAllLineAccounts.mockResolvedValue(false);

    const response = await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 0, expectedDraftRevision: 1 }, 'e2e-key-0002');
    expect(response.status).toBe(404);
  });
});

function seedMedia(id: string, accountId: string, key: string): void {
  store.raw.prepare(`
    INSERT INTO media
      (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key, created_at)
    VALUES (?, ?, 'image', ?, 'image/png', 10, ?, '2026-09-16')
  `).run(id, accountId, `${id}.png`, key);
}

function mediaImageContent(key: string): string {
  const url = `https://worker.example.com/images/${key}`;
  return JSON.stringify({ originalContentUrl: url, previewImageUrl: url });
}

function usageCount(mediaId: string): number {
  return Number((store.raw.prepare(
    `SELECT COUNT(*) AS c FROM media_usages WHERE media_id = ?`,
  ).get(mediaId) as { c: number }).c);
}

describe('実route・実DB: メディア参照と使用台帳を原子更新する', () => {
  it('作成・更新・参照解除を保存直後の使用件数へ反映する', async () => {
    seedMedia('media-a', 'account-1', 'media/account-1/a.png');
    seedMedia('media-b', 'account-1', 'media/account-1/b.png');
    const created = await json('POST', '/api/templates', {
      accountId: 'account-1', name: '画像', messageType: 'image',
      messageContent: mediaImageContent('media/account-1/a.png'),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { data: { id: string } }).data.id;
    expect(usageCount('media-a')).toBe(1);

    expect((await json('PUT', `/api/templates/${id}`, {
      messageType: 'image', messageContent: mediaImageContent('media/account-1/b.png'),
    })).status).toBe(200);
    expect(usageCount('media-a')).toBe(1);
    expect(usageCount('media-b')).toBe(1);

    expect((await json('POST', `/api/templates/${id}/publish`, {
      expectedVersion: 0, expectedDraftRevision: 2,
    }, 'route-media-publish-1')).status).toBe(200);
    expect(usageCount('media-a')).toBe(0);
    expect(usageCount('media-b')).toBe(1);

    expect((await json('PUT', `/api/templates/${id}`, {
      messageType: 'image', messageContent: mediaImageContent('external/not-library.png'),
    })).status).toBe(200);
    expect((await json('POST', `/api/templates/${id}/publish`, {
      expectedVersion: 1, expectedDraftRevision: 1,
    }, 'route-media-publish-2')).status).toBe(200);
    expect(usageCount('media-b')).toBe(0);
  });

  it('別account参照は422で拒否し書込み0件', async () => {
    seedMedia('media-other', 'account-2', 'media/account-2/other.png');
    const response = await json('POST', '/api/templates', {
      accountId: 'account-1', name: '別account', messageType: 'image',
      messageContent: mediaImageContent('media/account-2/other.png'),
    });
    expect(response.status).toBe(422);
    expect(store.raw.prepare(`SELECT COUNT(*) AS c FROM templates`).get()).toEqual({ c: 0 });
    expect(usageCount('media-other')).toBe(0);
  });

  it('既存テンプレートの別account参照更新も422で拒否する', async () => {
    seedMedia('media-a', 'account-1', 'media/account-1/a.png');
    seedMedia('media-other', 'account-2', 'media/account-2/other.png');
    const created = await json('POST', '/api/templates', {
      accountId: 'account-1', name: '画像', messageType: 'image',
      messageContent: mediaImageContent('media/account-1/a.png'),
    });
    const id = ((await created.json()) as { data: { id: string } }).data.id;

    const response = await json('PUT', `/api/templates/${id}`, {
      messageType: 'image', messageContent: mediaImageContent('media/account-2/other.png'),
    });
    expect(response.status).toBe(422);
    const row = store.raw.prepare(
      `SELECT draft_message_content, draft_revision FROM templates WHERE id = ?`,
    ).get(id) as { draft_message_content: string; draft_revision: number };
    expect(row.draft_message_content).toContain('media/account-1/a.png');
    expect(row.draft_revision).toBe(1);
    expect(usageCount('media-a')).toBe(1);
    expect(usageCount('media-other')).toBe(0);
  });

  it('台帳書込み失敗は500で参照保存も0件にrollbackする', async () => {
    seedMedia('media-a', 'account-1', 'media/account-1/a.png');
    store.raw.exec(`
      CREATE TRIGGER fail_media_usage_insert
      BEFORE INSERT ON media_usages
      BEGIN SELECT RAISE(ABORT, 'forced_media_usage_failure'); END;
    `);
    const response = await json('POST', '/api/templates', {
      accountId: 'account-1', name: '失敗', messageType: 'image',
      messageContent: mediaImageContent('media/account-1/a.png'),
    });
    expect(response.status).toBe(500);
    expect(store.raw.prepare(`SELECT COUNT(*) AS c FROM templates`).get()).toEqual({ c: 0 });
    expect(usageCount('media-a')).toBe(0);
  });

  it('PUT読取後の同時公開は409にし、勝者の本文と台帳を変えない', async () => {
    seedMedia('media-a', 'account-1', 'media/account-1/a.png');
    seedMedia('media-b', 'account-1', 'media/account-1/b.png');
    seedMedia('media-c', 'account-1', 'media/account-1/c.png');
    const created = await json('POST', '/api/templates', {
      accountId: 'account-1', name: '画像', messageType: 'image',
      messageContent: mediaImageContent('media/account-1/a.png'),
    });
    const id = ((await created.json()) as { data: { id: string } }).data.id;
    const baseDb = store.db;
    let raced = false;
    const racingDb = {
      ...baseDb,
      prepare(query: string) {
        const statement = baseDb.prepare(query);
        if (!query.includes('draft_revision = draft_revision + 1')) return statement;
        return {
          ...statement,
          bind(...values: unknown[]) {
            if (!raced) {
              raced = true;
              store.raw.transaction(() => {
                store.raw.prepare(`
                  UPDATE templates
                     SET message_content = ?, draft_message_content = NULL,
                         draft_message_type = NULL, draft_revision = 0,
                         published_version = 1
                   WHERE id = ?
                `).run(mediaImageContent('media/account-1/b.png'), id);
                store.raw.prepare(
                  `DELETE FROM media_usages WHERE ref_kind = 'template' AND ref_id = ?`,
                ).run(id);
                store.raw.prepare(`
                  INSERT INTO media_usages (media_id, ref_kind, ref_id, scanned_at)
                  VALUES ('media-b', 'template', ?, '2026-09-16')
                `).run(id);
              })();
            }
            return statement.bind(...values);
          },
        } as D1PreparedStatement;
      },
    } as D1Database;

    const response = await json('PUT', `/api/templates/${id}`, {
      messageType: 'image', messageContent: mediaImageContent('media/account-1/c.png'),
    }, undefined, racingDb);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false });
    const row = store.raw.prepare(`
      SELECT message_content, draft_message_content, published_version, draft_revision
      FROM templates WHERE id = ?
    `).get(id) as {
      message_content: string;
      draft_message_content: string | null;
      published_version: number;
      draft_revision: number;
    };
    expect(row.message_content).toContain('media/account-1/b.png');
    expect(row).toMatchObject({
      draft_message_content: null, published_version: 1, draft_revision: 0,
    });
    expect(usageCount('media-a')).toBe(0);
    expect(usageCount('media-b')).toBe(1);
    expect(usageCount('media-c')).toBe(0);
  });
});

describe('実DB: 一覧は公開版を主に返し、アカウントで絞れる', () => {
  it('下書きがあっても一覧の主文は公開版で、未公開は目印つき', async () => {
    const id = await createTemplateOnDb();
    await json('PUT', `/api/templates/${id}`, { messageContent: '編集中の本文' });

    const listed = await app().request('/api/templates?account_id=account-1', {}, { DB: store.db } as Env['Bindings']);
    expect(listed.status).toBe(200);
    const body = await listed.json() as { data: Array<Record<string, unknown>> };
    const row = body.data.find((item) => item['id'] === id)!;
    // 主文は公開版(作った直後の内容)。未公開の目印つき。
    expect(row).toMatchObject({
      messageContent: '最初の本文',
      hasDraft: true,
      publishedVersion: 0,
      publishedAt: null,
    });
  });

  it('選んだアカウントと違う持ち主は一覧に出ない', async () => {
    const mine = await createTemplateOnDb('account-1');
    const other = await createTemplateOnDb('account-2');
    // 受信箱で選び直した後は、選んだアカウントの可視範囲だけになる。
    accountAccess.getVisibleLineAccountScope.mockResolvedValue({
      allowedAccountIds: ['account-1'],
      canSeeUnassigned: false,
    });

    const listed = await app().request('/api/templates?account_id=account-1', {}, { DB: store.db } as Env['Bindings']);
    const body = await listed.json() as { data: Array<Record<string, unknown>> };
    const ids = body.data.map((item) => item['id']);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(other);
  });
});

describe('実DB: 削除・同時編集・冪等の保証', () => {
  it('質問の削除は公開で消えたままになり、旧値が復活しない', async () => {
    const created = await json('POST', '/api/templates', {
      accountId: 'account-1',
      name: '質問つき',
      messageType: 'text',
      messageContent: '最初の本文',
      question: { text: '続けますか?', tapMode: 'single', choices: [{ label: 'はい', behavior: 'none' }] },
    });
    const id = ((await created.json()) as { data: { id: string } }).data.id;
    await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 0, expectedDraftRevision: 1 }, 'e2e-question-1');

    await json('PUT', `/api/templates/${id}`, { question: null });
    const published = await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 1, expectedDraftRevision: 1 }, 'e2e-question-2');
    expect(published.status).toBe(200);

    const row = await getTemplateById(store.db, id);
    expect(row?.question_json).toBeNull();
  });

  it('検査後に下書きが変わったら、古い下書き版での公開を止める', async () => {
    const id = await createTemplateOnDb();
    await json('PUT', `/api/templates/${id}`, { messageContent: '確認した本文' });
    const detail = await app().request(`/api/templates/${id}`, {}, { DB: store.db } as Env['Bindings']);
    const seen = ((await detail.json()) as { data: { draftRevision: number } }).data;

    await json('PUT', `/api/templates/${id}`, { messageContent: '確認していない本文' });
    const stale = await json(
      'POST', `/api/templates/${id}/publish`,
      { expectedVersion: 0, expectedDraftRevision: seen.draftRevision }, 'e2e-draft-cas',
    );
    expect(stale.status).toBe(409);

    const row = await getTemplateById(store.db, id);
    expect(row?.published_version).toBe(0);
  });

  it('後日の同キー再試行で別の下書きを出す使い回しは409', async () => {
    const id = await createTemplateOnDb();
    await json('PUT', `/api/templates/${id}`, { messageContent: '最初の公開' });
    await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 0, expectedDraftRevision: 2 }, 'e2e-reuse-key');

    await json('PUT', `/api/templates/${id}`, { messageContent: '次の編集' });
    const retry = await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 1, expectedDraftRevision: 1 }, 'e2e-reuse-key');
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({
      success: false,
      error: '同じ確認キーが別の公開操作で使われています',
    });

    const row = await getTemplateById(store.db, id);
    expect(row?.message_content).toBe('最初の公開');
  });

  it('同じ内容の同キー再試行は記録時の版・本文をそのまま返す(固定応答)', async () => {
    const id = await createTemplateOnDb();
    await json('PUT', `/api/templates/${id}`, { messageContent: '最初の公開' });
    await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 0, expectedDraftRevision: 2 }, 'e2e-fixed-key');

    await json('PUT', `/api/templates/${id}`, { messageContent: '2回目の公開' });
    await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 1, expectedDraftRevision: 1 }, 'e2e-fixed-key-2');

    const retry = await json('POST', `/api/templates/${id}/publish`, { expectedVersion: 2, expectedDraftRevision: 0 }, 'e2e-fixed-key');
    expect(await retry.json()).toMatchObject({
      success: true,
      data: {
        published: false,
        replayed: true,
        publishedVersion: 1,
        messageContent: '最初の公開',
      },
    });

    const row = await getTemplateById(store.db, id);
    expect(row?.published_version).toBe(2);
    expect(row?.message_content).toBe('2回目の公開');
  });

  it('別キーの同時公開は1つだけ通り、負けは409で版は1つだけ進む', async () => {
    const id = await createTemplateOnDb();
    const [first, second] = await Promise.all([
      json('POST', `/api/templates/${id}/publish`, { expectedVersion: 0, expectedDraftRevision: 1 }, 'e2e-race-a'),
      json('POST', `/api/templates/${id}/publish`, { expectedVersion: 0, expectedDraftRevision: 1 }, 'e2e-race-b'),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);

    const row = await getTemplateById(store.db, id);
    expect(row?.published_version).toBe(1);
  });
});

describe('質問の追加処理を保存して読み戻す', () => {
  it('既存の質問のタグと合計点を保存し、別店のタグの更新を拒否する', async () => {
    store.raw.exec(`INSERT INTO tenants(id,name) VALUES ('tenant','Tenant');
      INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES ('account-1','Shop','c','t','s','tenant'),('other','Other','o','t','s','tenant');
      INSERT INTO tags(id,name,line_account_id) VALUES ('tag-own','興味','account-1'),('tag-out','別店','other');`);
    const question={text:'続けますか',tapMode:'single',choices:[{label:'はい',behavior:'none',addTagIds:['tag-own'],scoreChange:10}]};
    const created=await json('POST','/api/templates',{accountId:'account-1',name:'質問',messageType:'text',messageContent:question.text,question});
    expect(created.status).toBe(201);
    const body=await created.json() as {data:{id:string;question:unknown}};
    expect(body.data.question).toEqual(question);
    const saved=await json('PUT',`/api/templates/${body.data.id}`,{question:{...question,choices:[{...question.choices[0],scoreChange:20}]}});
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({data:{question:{choices:[{scoreChange:20,addTagIds:['tag-own']}]}}});
    const rejected=await json('PUT',`/api/templates/${body.data.id}`,{question:{...question,choices:[{...question.choices[0],addTagIds:['tag-out']}]}});
    expect(rejected.status).toBe(422);
    expect(await rejected.json()).toMatchObject({code:'TAP_EXTRA_INVALID'});
  });
});

describe('リッチテキストの追加処理の保存', () => {
  it.each(['rich_message','imagemap'])('%sのテキストにタグ・合計点を保存し、公開版へ渡す', async messageType => {
    store.raw.exec(`INSERT INTO tenants(id,name) VALUES ('tenant','Tenant');
      INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES ('account-1','Shop','c','t','s','tenant');
      INSERT INTO tags(id,name,line_account_id) VALUES ('tag-own','興味','account-1');`);
    const tapExtras={tagIds:['tag-own'],scoreChange:10};
    const content={baseUrl:'https://image.test/map',imageUrl:'https://image.test/map/1040',baseSize:{width:1040,height:520},altText:'予約案内',
      ...(messageType==='rich_message' ? {tapAreas:[{x:0,y:0,width:100,height:100,actionType:'message',text:'予約したい',tapExtras}]}
        : {actions:[{type:'message',text:'予約したい',tapExtras,area:{x:0,y:0,width:1040,height:520}}]})};
    const messageContent=JSON.stringify(content);
    const response=await json('POST','/api/templates',{accountId:'account-1',name:'予約案内',messageType,messageContent});
    expect(response.status).toBe(201);
    const body=await response.json() as {data:{id:string}};
    const published=await json('POST',`/api/templates/${body.data.id}/publish`,{expectedVersion:0,expectedDraftRevision:1},`rich-text-extras-${messageType}`);
    expect(published.status).toBe(200);
    const saved=await getTemplateById(store.db,body.data.id);
    expect(saved!.message_content).toBe(messageContent);
    expect(saved!.published_version).toBe(1);
  });
});

describe('複数通テンプレートの新規保存', () => {
  it('複製した全通を再取得でき、公開版にも全通が残る', async () => {
    const messageBubbles = [
      { id: 'first', type: 'text', content: { text: '1通目' } },
      { id: 'second', type: 'text', content: { text: '2通目' } },
    ];
    const created = await json('POST', '/api/templates', { accountId: 'account-1', name: '複製した見本', messageType: 'text', messageContent: '1通目', messageBubbles });
    expect(created.status).toBe(201);
    const { data } = await created.json() as { data: { id: string } };
    const reread = await app().request(`/api/templates/${data.id}`, {}, { DB: store.db } as Env['Bindings']);
    expect((await reread.json() as { data: { messageBubbles: unknown } }).data.messageBubbles).toEqual(messageBubbles);
    const published = await json('POST', `/api/templates/${data.id}/publish`, { expectedVersion: 0, expectedDraftRevision: 1 }, 'copy-publish');
    expect(published.status).toBe(200);
    const versions = await app().request(`/api/templates/${data.id}/versions`, {}, { DB: store.db } as Env['Bindings']);
    expect((await versions.json() as { data: Array<{ messageBubbles: unknown }> }).data[0].messageBubbles).toEqual(messageBubbles);
  });
});

it.each([[], Array.from({ length: 6 }, (_, i) => ({ id: String(i), type: 'text', content: { text: '見本' } })), [{ id: 'empty', type: 'text', content: {} }], [{ id: 'ref', type: 'text', content: { text: '見本', templateId: 'other' } }]].map(messageBubbles => ({ messageBubbles })))('不正な複数通を保存せず拒否する %j', async ({ messageBubbles }) => {
  const response = await json('POST', '/api/templates', { accountId: 'account-1', name: '見本', messageType: 'text', messageContent: '本文', messageBubbles });
  expect(response.status).toBe(422);
  expect(store.raw.prepare('SELECT COUNT(*) AS count FROM templates').get()).toEqual({ count: 0 });
});
