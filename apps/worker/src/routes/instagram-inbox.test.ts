import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import * as instagramService from '../services/instagram.js';
import { instagram } from './instagram.js';

let db: SqliteD1;

const owner: AuthenticatedStaff = {
  id: 'owner-1',
  name: '見本 オーナー',
  role: 'owner',
  readOnly: false,
  tenantId: 't1',
  permissionKeys: [],
};

const admin: AuthenticatedStaff = {
  id: 'admin-1',
  name: '見本 管理者',
  role: 'admin',
  readOnly: false,
  tenantId: 't1',
  permissionKeys: [],
};

const member: AuthenticatedStaff = {
  id: 'staff-1',
  name: '見本 担当者',
  role: 'staff',
  readOnly: false,
  tenantId: 't1',
  permissionKeys: ['/chats'],
};

const hqOperatorMember: AuthenticatedStaff = {
  ...member,
  id: 'staff-hq',
  hqRole: 'operator',
};

const viewer: AuthenticatedStaff = {
  ...admin,
  id: 'viewer-1',
  name: '見本 閲覧者',
  readOnly: true,
};

const config = {
  META_APP_ID: '100',
  META_APP_SECRET: 'secret_mock',
  INSTAGRAM_APP_ID: '200',
  INSTAGRAM_APP_SECRET: 'ig_secret_mock',
  META_REDIRECT_URI: 'https://worker.test/api/instagram/oauth/callback',
  META_GRAPH_API_VERSION: 'v24.0',
  META_TOKEN_ENCRYPTION_KEY: btoa('x'.repeat(32)),
  META_WEBHOOK_VERIFY_TOKEN: 'verify_mock',
};

function app(staff: AuthenticatedStaff = admin, configured = true) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: db.db, ...(configured ? config : {}) } as Env['Bindings'];
    c.set('staff', staff);
    await next();
  });
  instance.route('/', instagram);
  return instance;
}

async function seedConnectedDmInbox() {
  const encrypted = await instagramService.encryptInstagramCredential('user_token_mock', config.META_TOKEN_ENCRYPTION_KEY);
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
  db.raw.prepare(
    `INSERT INTO instagram_connections
       (id,line_account_id,page_id,instagram_id,page_name,username,page_token_encrypted,user_token_encrypted,expires_at,refreshed_at,connected_by,version,scopes,sort_order)
     VALUES ('igc-1','a1','20','20','見本 店舗','sample_shop',?,?,?,?,'admin-1',1,'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_messages',0)`,
  ).run(encrypted, encrypted, future, now);
  db.raw.prepare(
    `INSERT INTO instagram_messages
       (id,line_account_id,instagram_id,sender_id,recipient_id,content,received_at,created_at)
     VALUES ('m1','a1','20','customer','20','在庫を教えてください',?,?)`,
  ).run(now, now);
}

function sendReply(staff: AuthenticatedStaff, key: string, text = '在庫がございます') {
  return app(staff).request('/api/instagram/messages/m1/reply?lineAccountId=a1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ text }),
  });
}

function resolveReply(staff: AuthenticatedStaff, body: Record<string, unknown>) {
  return app(staff).request('/api/instagram/conversations/customer/resolve?lineAccountId=a1&instagramId=20', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  db = createTestD1();
  db.raw.exec(
    "INSERT INTO tenants(id,name) VALUES('t1','見本 組織'); INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a1','1','見本 アカウント','','','t1');",
  );
  db.raw.exec(
    "INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff-1','見本 担当者','staff','k1','t1'),('staff-hq','見本 統括担当','staff','k2','t1');",
  );
});

afterEach(() => {
  db.raw.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function postEcho(input: { time: number; sender?: string; text?: string; mid?: string; deleted?: boolean }) {
  const raw = JSON.stringify({ object: 'instagram', entry: [{ id: '20', messaging: [{ sender: { id: input.sender ?? '20' }, recipient: { id: 'customer' }, timestamp: input.time, message: { mid: input.mid ?? 'echo-test', text: input.text ?? '返信', is_echo: true, is_deleted: input.deleted } }] }] });
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(config.META_APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw))), x => x.toString(16).padStart(2, '0')).join('');
  return app().request('/api/instagram/webhook', { method: 'POST', headers: { 'X-Hub-Signature-256': `sha256=${signature}` }, body: raw });
}

function seedOutbound(status: string, at: string, content = '返信', resolvedAt = at) {
  const key = crypto.randomUUID();
  db.raw.prepare(`INSERT INTO instagram_outbound_messages
    (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at,resolved_by_staff_id,resolved_at,resolution_kind,resolution_evidence)
    VALUES (?,'a1','20','customer','owner-1',?,?,?,'owner-1',?,'reason','確認')`).run(key, content, status, at, resolvedAt);
  return key;
}

describe('Instagram DM 未送信確定と再送の制御', () => {
  it('結果不明は理由を入れても同じキー・新しいキーで再送できない', async () => {
    await seedConnectedDmInbox();
    const send = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(Response.json({ data: [] }));
    vi.stubGlobal('fetch', send);
    const key = crypto.randomUUID();
    expect((await sendReply(member, key)).status).toBe(502);
    db.raw.prepare("UPDATE instagram_outbound_messages SET created_at=? WHERE idempotency_key=?").run(new Date(Date.now() - 360000).toISOString(), key);
    expect((await resolveReply(admin, { key, outcome: 'not_sent', reason: '確認した' })).status).toBe(409);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key)).toEqual({ status: 'unknown' });
    expect((await sendReply(member, key)).status).toBe(409);
    expect((await sendReply(member, crypto.randomUUID())).status).toBe(409);
    expect(send.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('90日後の縮小処理後も結果不明の返信は再送できず本文と理由は消去される', async () => {
    await seedConnectedDmInbox();
    const key = seedOutbound('unknown', '2020-01-01T00:00:00.000Z', 'お客さま氏名入り本文');
    await instagramService.purgeInstagramTransientData(db.db, new Date());
    expect((await sendReply(member, key, 'お客さま氏名入り本文')).status).toBe(409);
    expect((await sendReply(member, crypto.randomUUID())).status).toBe(409);
    expect(
      db.raw.prepare('SELECT status,content,staff_id,resolution_evidence FROM instagram_outbound_messages WHERE idempotency_key=?').get(key),
    ).toEqual({ status: 'unknown', content: '', staff_id: 'redacted', resolution_evidence: null });
  });

  it('LINEアカウントが削除済みまたは停止中のときは返信を止めてMetaへ送らない', async () => {
    await seedConnectedDmInbox();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    db.raw.prepare(`UPDATE line_accounts SET is_active = 0, archived_at = '2026-12-04T00:00:00.000Z' WHERE id = 'a1'`).run();
    const res = await sendReply(member, crypto.randomUUID(), '返信テスト');
    expect(res.status).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('過去の未送信確定記録も新しいキーで再送できない', async () => {
    await seedConnectedDmInbox();
    const key = seedOutbound('not_sent_confirmed', new Date(Date.now() - 360000).toISOString());
    expect((await sendReply(member, key, '返信')).status).toBe(409);
    expect((await sendReply(member, crypto.randomUUID())).status).toBe(409);
    const detail = await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20');
    expect((await detail.json() as any).data.pendingReply.canResolveNotSent).toBe(false);
  });

  it('過去の未送信確定を送信済みに直すと根拠種別は残さない', async () => {
    await seedConnectedDmInbox();
    const key = seedOutbound('not_sent_confirmed', new Date(Date.now() - 360000).toISOString());
    expect((await resolveReply(owner, { key, outcome: 'sent' })).status).toBe(200);
    expect(db.raw.prepare('SELECT status,resolution_kind FROM instagram_outbound_messages WHERE idempotency_key=?').get(key))
      .toEqual({ status: 'sent', resolution_kind: null });
  });

  it('Meta側の会話に見当たらなくても同じ文面があっても結果不明のままにする', async () => {
    await seedConnectedDmInbox();
    const firstKey = crypto.randomUUID();
    const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === 'POST' && url.pathname.endsWith('/messages')) {
        throw new Error('network_lost');
      }
      if (url.pathname.endsWith('/conversations')) {
        return Response.json({
          data: [{
            id: 'conv-1',
            messages: {
              data: [{
                id: 'm-in',
                message: '在庫を教えてください',
                created_time: '2020-01-01T00:00:00+0000',
                from: { id: 'customer' },
              }],
            },
          }],
        });
      }
      return Response.json({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    expect((await sendReply(owner, firstKey)).status).toBe(502);

    db.raw.prepare("UPDATE instagram_outbound_messages SET created_at=? WHERE idempotency_key=?").run(new Date(Date.now() - 360000).toISOString(), firstKey);
    // 履歴に見当たらないことは未送信を保証しない。
    const resolved = await resolveReply(owner, { key: firstKey, outcome: 'not_sent' });
    expect(resolved.status).toBe(409);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(firstKey)).toEqual({ status: 'unknown' });

    // Meta 側の会話に同じ返信が届いていた場合は未送信確定を拒み、再送も許さない。
    db.raw.prepare("UPDATE instagram_outbound_messages SET status='sent' WHERE idempotency_key=?").run(firstKey);
    const deliveredKey = crypto.randomUUID();
    const createdAt = new Date(Date.now() - 360000).toISOString();
    db.raw.prepare(
      `INSERT INTO instagram_outbound_messages
         (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at)
       VALUES (?,'a1','20','customer','owner-1','すでに届いた返信','unknown',?)`,
    ).run(deliveredKey, createdAt);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      data: [{
        id: 'conv-1',
        messages: {
          data: [{
            id: 'meta-out-1',
            message: 'すでに届いた返信',
            created_time: createdAt,
            from: { id: '20' },
          }],
        },
      }],
    })));
    expect((await resolveReply(owner, { key: deliveredKey, outcome: 'not_sent' })).status).toBe(409);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(deliveredKey)).toEqual({ status: 'unknown' });
  });

  it('根拠を示せないとき（理由文がなくMeta側の会話取得も失敗または接続不可）は未送信確定も再送も許さない', async () => {
    await seedConnectedDmInbox();
    const key = crypto.randomUUID();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('timeout')));
    expect((await sendReply(admin, key)).status).toBe(502);

    db.raw.prepare("UPDATE instagram_outbound_messages SET created_at=? WHERE idempotency_key=?").run(new Date(Date.now() - 360000).toISOString(), key);
    // 1) Meta 会話取得が通信失敗
    const sendOrRead = vi.fn().mockRejectedValue(new Error('meta_down'));
    vi.stubGlobal('fetch', sendOrRead);
    expect((await resolveReply(admin, { key, outcome: 'not_sent' })).status).toBe(502);
    expect((await resolveReply(admin, { key, outcome: 'not_sent', reason: '   ' })).status).toBe(502);
    expect((await sendReply(admin, crypto.randomUUID())).status).toBe(409);

    // 2) Meta 会話取得が 500 応答
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 2 } }, { status: 500 })));
    expect((await resolveReply(admin, { key, outcome: 'not_sent' })).status).toBe(502);
    expect((await sendReply(admin, crypto.randomUUID())).status).toBe(409);

    // 3) 接続期限切れで Meta の会話を読めない
    db.raw.exec("UPDATE instagram_connections SET expires_at='2000-01-01T00:00:00.000Z'");
    expect((await resolveReply(admin, { key, outcome: 'not_sent' })).status).toBe(409);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key))
      .toEqual({ status: 'unknown' });
    expect((await sendReply(admin, crypto.randomUUID())).status).toBe(409);
  });

  it('閲覧のみ・担当者では未送信と決められず、再送も解放されない', async () => {
    await seedConnectedDmInbox();
    const key = crypto.randomUUID();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('timeout')));
    expect((await sendReply(member, key)).status).toBe(502);

    const payload = { key, outcome: 'not_sent', reason: 'Instagramアプリで未送信を確認' };
    expect((await resolveReply(viewer, payload)).status).toBe(403);
    expect((await resolveReply(member, payload)).status).toBe(403);
    expect((await resolveReply(hqOperatorMember, payload)).status).toBe(403);

    expect(db.raw.prepare('SELECT status,resolved_by_staff_id FROM instagram_outbound_messages WHERE idempotency_key=?').get(key))
      .toEqual({ status: 'unknown', resolved_by_staff_id: null });
    expect((await sendReply(member, crypto.randomUUID())).status).toBe(409);
  });

  it('会話や履歴を最後まで読めなくても読み切っても未送信にはしない', async () => {
    await seedConnectedDmInbox();
    const key = crypto.randomUUID();
    const createdAt = '2025-05-01T00:00:00.700Z';
    db.raw.prepare(
      `INSERT INTO instagram_outbound_messages
         (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at)
       VALUES (?,'a1','20','customer','owner-1','在庫がございます','unknown',?)`,
    ).run(key, createdAt);

    // 1) 外側の会話一覧に未確認の次ページがあり取得できない場合は確定しない
    vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.searchParams.get('after') === 'conv-page-2') {
        return Response.json({ error: { code: 2 } }, { status: 500 });
      }
      return Response.json({
        data: [],
        paging: { next: 'https://graph.instagram.com/v24.0/20/conversations?after=conv-page-2' },
      });
    }));
    expect((await resolveReply(owner, { key, outcome: 'not_sent' })).status).toBe(502);
    expect((await sendReply(owner, crypto.randomUUID())).status).toBe(409);

    // 2) 1ページ目の末尾が 23:59:59Z（照合下限 23:59:55.700Z より新しい）で次ページに返信がある場合は拒否する
    let messagePageCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/conv-1/messages')) {
        messagePageCalls += 1;
        return Response.json({
          data: [{
            id: 'meta-page2-hit',
            message: '在庫がございます',
            created_time: '2025-04-30T23:59:58+0000',
            from: { id: '20' },
          }],
        });
      }
      return Response.json({
        data: [{
          id: 'conv-1',
          messages: {
            data: [{
              id: 'm-cust-1',
              message: '確認お願いします',
              created_time: '2025-04-30T23:59:59+0000',
              from: { id: 'customer' },
            }],
            paging: { next: 'https://graph.instagram.com/v24.0/conv-1/messages?after=msg-page-2' },
          },
        }],
      });
    }));
    expect((await resolveReply(owner, { key, outcome: 'not_sent' })).status).toBe(409);
    expect(messagePageCalls).toBe(1);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key)).toEqual({ status: 'unknown' });
    db.raw.prepare("UPDATE instagram_outbound_messages SET status='unknown',meta_message_id=NULL WHERE idempotency_key=?").run(key);

    // 3) ページ数が多すぎて照合下限より古い時刻へ到達できない場合は確定しない
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      data: [{
        id: 'conv-1',
        messages: {
          data: [{
            id: 'm-recent',
            message: '最近の会話',
            created_time: '2025-05-01T00:00:00+0000',
            from: { id: 'customer' },
          }],
          paging: { next: 'https://graph.instagram.com/v24.0/conv-1/messages?after=endless' },
        },
      }],
    })));
    expect((await resolveReply(owner, { key, outcome: 'not_sent' })).status).toBe(502);
    expect((await sendReply(owner, crypto.randomUUID())).status).toBe(409);

    // 4) 同一時刻のページ境界（oldestTime === windowStartMs）でも次ページを読み、厳密に古い時刻まで確認してから確定する
    const exactBoundaryKey = crypto.randomUUID();
    db.raw.prepare('UPDATE instagram_outbound_messages SET idempotency_key=?,created_at=? WHERE idempotency_key=?')
      .run(exactBoundaryKey, '2025-05-01T00:00:00.000Z', key);
    let boundaryPage2Fetched = false;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.searchParams.get('after') === 'conv-page-2') {
        return Response.json({
          data: [{
            id: 'conv-1',
            messages: {
              data: [{
                id: 'm-boundary',
                message: '境界時刻の受信',
                created_time: '2025-04-30T23:59:55.000Z',
                from: { id: 'customer' },
              }],
              paging: { next: 'https://graph.instagram.com/v24.0/conv-1/messages?after=boundary-page-2' },
            },
          }],
        });
      }
      if (url.pathname.endsWith('/conv-1/messages')) {
        boundaryPage2Fetched = true;
        return Response.json({
          data: [{
            id: 'm-older',
            message: 'さらに古い受信',
            created_time: '2025-04-30T23:59:54.000Z',
            from: { id: 'customer' },
          }],
          paging: { next: 'https://graph.instagram.com/v24.0/conv-1/messages?after=boundary-page-3' },
        });
      }
      return Response.json({
        data: [],
        paging: { next: 'https://graph.instagram.com/v24.0/20/conversations?after=conv-page-2' },
      });
    }));
    expect((await resolveReply(owner, { key: exactBoundaryKey, outcome: 'not_sent' })).status).toBe(409);
    expect(boundaryPage2Fetched).toBe(true);
    expect(db.raw.prepare('SELECT status,resolution_kind FROM instagram_outbound_messages WHERE idempotency_key=?').get(exactBoundaryKey))
      .toEqual({ status: 'unknown', resolution_kind: null });
  });

  it('返信の識別子で対象を照合し、識別子で照合できない同文返信は送信済みと決めつけず保留する', async () => {
    await seedConnectedDmInbox();

    // 1) 識別子未取得（meta_message_id = null）で、後から別経路で送られた同文返信（01:00:00Z）がある場合：
    //    「送信済みとして記録してください」とは案内せず、照合不能として自動確定と再送を止める。
    const ambiguousKey = crypto.randomUUID();
    db.raw.prepare(
      `INSERT INTO instagram_outbound_messages
         (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at)
       VALUES (?,'a1','20','customer','owner-1','ありがとうございます','unknown','2025-05-01T00:00:00.700Z')`,
    ).run(ambiguousKey);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      data: [{
        id: 'conv-1',
        messages: {
          data: [{
            id: 'mid-manual-later',
            message: 'ありがとうございます',
            created_time: '2025-05-01T01:00:00.000Z',
            from: { id: '20' },
          }],
        },
      }],
    })));
    const ambiguousRes = await resolveReply(owner, { key: ambiguousKey, outcome: 'not_sent' });
    expect(ambiguousRes.status).toBe(409);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(ambiguousKey)).toEqual({ status: 'unknown' });
    db.raw.prepare("UPDATE instagram_outbound_messages SET status='unknown',meta_message_id=NULL WHERE idempotency_key=?").run(ambiguousKey);

    // 2) 過去の同文返信（照合下限より前）や、DBの別送信行で meta_message_id が既知の同文返信は対象と取り違えない
    const knownSentKey = crypto.randomUUID();
    db.raw.prepare(
      `INSERT INTO instagram_outbound_messages
         (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,meta_message_id,created_at,sent_at)
       VALUES (?,'a1','20','customer','owner-1','ありがとうございます','sent','mid-known-sent','2025-05-01T00:10:00.000Z','2025-05-01T00:10:01.000Z')`,
    ).run(knownSentKey);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      data: [{
        id: 'conv-1',
        messages: {
          data: [
            {
              id: 'mid-known-sent',
              message: 'ありがとうございます',
              created_time: '2025-05-01T00:10:01.000Z',
              from: { id: '20' },
            },
            {
              id: 'mid-before-attempt',
              message: 'ありがとうございます',
              created_time: '2025-04-30T23:50:00.000Z',
              from: { id: '20' },
            },
          ],
        },
      }],
    })));
    expect((await resolveReply(owner, { key: ambiguousKey, outcome: 'not_sent' })).status).toBe(409);

    // 3) 対象行に meta_message_id がある場合は識別子の一致だけで厳密に判定する
    db.raw.prepare("UPDATE instagram_outbound_messages SET status='sent' WHERE idempotency_key=?").run(ambiguousKey);
    const withIdKey = crypto.randomUUID();
    db.raw.prepare(
      `INSERT INTO instagram_outbound_messages
         (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,meta_message_id,created_at)
       VALUES (?,'a1','20','customer','owner-1','ありがとうございます','unknown','mid-target-exact','2025-05-01T00:20:00.000Z')`,
    ).run(withIdKey);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      data: [{
        id: 'conv-1',
        messages: {
          data: [{
            id: 'mid-target-exact',
            message: 'ありがとうございます',
            created_time: '2025-05-01T00:20:01.000Z',
            from: { id: '20' },
          }],
        },
      }],
    })));
    const exactHit = await resolveReply(owner, { key: withIdKey, outcome: 'not_sent' });
    expect(exactHit.status).toBe(200);
    expect(((await exactHit.json()) as { data: { message: string } }).data.message).toContain('送信済みにしました');
    db.raw.prepare("UPDATE instagram_outbound_messages SET status='unknown' WHERE idempotency_key=?").run(withIdKey);

    // 別IDでも同文があれば、未送信とは確定しない
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      data: [{
        id: 'conv-1',
        messages: {
          data: [{
            id: 'mid-different-id',
            message: 'ありがとうございます',
            created_time: '2025-05-01T00:20:02.000Z',
            from: { id: '20' },
          }],
        },
      }],
    })));
    expect((await resolveReply(owner, { key: withIdKey, outcome: 'not_sent' })).status).toBe(409);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(withIdKey)).toEqual({ status: 'unknown' });
  });

  it('Metaの反映待ちの5分間は理由を入力しても未送信を確定できない', async () => {
    await seedConnectedDmInbox();
    const key = crypto.randomUUID();
    db.raw.prepare(`INSERT INTO instagram_outbound_messages
      (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at)
      VALUES (?,'a1','20','customer','owner-1','返信','unknown',?)`).run(key, new Date().toISOString());
    expect((await resolveReply(owner, { key, outcome: 'not_sent', reason: '確認した' })).status).toBe(409);
  });

  it('改行と前後空白を揃えて同文でも識別できなければ結果不明にする', async () => {
    await seedConnectedDmInbox();
    const key = crypto.randomUUID(), at = new Date(Date.now() - 360000).toISOString();
    db.raw.prepare(`INSERT INTO instagram_outbound_messages
      (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at)
      VALUES (?,'a1','20','customer','owner-1','返信\nです','unknown',?)`).run(key, at);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{ messages: { data: [
      { id: 'echo1', message: ' 返信\r\nです ', created_time: at, from: { id: '20' } },
    ] } }] })));
    expect((await resolveReply(owner, { key, outcome: 'not_sent', reason: '確認した' })).status).toBe(409);
    expect(db.raw.prepare('SELECT status,meta_message_id FROM instagram_outbound_messages WHERE idempotency_key=?').get(key))
      .toEqual({ status: 'unknown', meta_message_id: null });
  });

  it.each(['invalid', 'message-limit', 'conversation-limit'])('照合履歴を読み切れない %s は未送信と確定しない', async kind => {
    await seedConnectedDmInbox();
    const key = crypto.randomUUID(), at = new Date(Date.now() - 360000).toISOString();
    db.raw.prepare(`INSERT INTO instagram_outbound_messages
      (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at)
      VALUES (?,'a1','20','customer','owner-1','返信','unknown',?)`).run(key, at);
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo) => {
      calls++;
      const next = kind === 'invalid' ? 'https://evil.example/v24.0/messages' : 'https://graph.instagram.com/v24.0/next';
      if (kind === 'conversation-limit') return Response.json({ data: [], paging: { next } });
      const box = { data: [{ id: `m${calls}`, message: '別', created_time: at, from: { id: 'customer' } }], paging: { next } };
      return Response.json(new URL(String(input)).pathname.endsWith('/conversations') ? { data: [{ messages: box }] } : box);
    }));
    expect((await resolveReply(owner, { key, outcome: 'not_sent' })).status).toBe(502);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key)).toEqual({ status: 'unknown' });
    expect(calls).toBe(kind === 'invalid' ? 1 : 5);
  });

  it('照合中に他の担当者が確定して更新が0件なら成功を返さない', async () => {
    await seedConnectedDmInbox();
    const key = crypto.randomUUID(), at = new Date(Date.now() - 360000).toISOString();
    db.raw.prepare(`INSERT INTO instagram_outbound_messages
      (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at)
      VALUES (?,'a1','20','customer','owner-1','返信','unknown',?)`).run(key, at);
    vi.stubGlobal('fetch', vi.fn(async () => {
      db.raw.prepare("UPDATE instagram_outbound_messages SET status='sent' WHERE idempotency_key=?").run(key);
      return Response.json({ data: [] });
    }));
    expect((await resolveReply(owner, { key, outcome: 'not_sent' })).status).toBe(409);
  });

  it.each(['pending','unknown','not_sent_confirmed'])('echoで%sの返信を送信済みにして遅れた証拠を残す', async status => {
    await seedConnectedDmInbox();
    const key = crypto.randomUUID(), now = Date.now(), at = new Date(now - 1000).toISOString();
    db.raw.prepare(`INSERT INTO instagram_outbound_messages
      (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at,resolved_by_staff_id,resolved_at,resolution_kind,resolution_evidence)
      VALUES (?,'a1','20','customer','owner-1','返信',?,?, 'owner-1',?,'reason','確認')`).run(key, status, at, at);
    db.raw.prepare("UPDATE instagram_outbound_messages SET meta_message_id='late-mid' WHERE idempotency_key=?").run(key);
    if (status === 'not_sent_confirmed') {
      db.raw.prepare(`INSERT INTO instagram_outbound_messages
        (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at,sent_at)
        VALUES (?,'a1','20','customer','owner-1','返信','sent',?,?)`).run(crypto.randomUUID(), new Date(now + 1000).toISOString(), new Date(now + 1000).toISOString());
    }
    const raw = JSON.stringify({ object: 'instagram', entry: [{ id: '20', messaging: [{ sender: { id: '20' }, recipient: { id: 'customer' }, timestamp: now, message: { mid: 'late-mid', text: '返信', is_echo: true } }] }] });
    const cryptoKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(config.META_APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(raw))), x => x.toString(16).padStart(2,'0')).join('');
    const response = await app().request('/api/instagram/webhook', { method: 'POST', headers: { 'X-Hub-Signature-256': `sha256=${signature}` }, body: raw });
    expect(response.status).toBe(200);
    const row = db.raw.prepare('SELECT status,meta_message_id,resolution_evidence FROM instagram_outbound_messages WHERE idempotency_key=?').get(key) as { status: string; meta_message_id: string; resolution_evidence: string };
    expect(row.status).toBe('sent');
    expect(row.meta_message_id).toBe('late-mid');
    expect(row.resolution_evidence.includes('[echo_after_not_sent]')).toBe(status === 'not_sent_confirmed');
    if (status === 'not_sent_confirmed') {
      const detail = await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20');
      expect(((await detail.json()) as {data: {lateEchoNotice: string}}).data.lateEchoNotice).toContain('二重送信');
    }
  });

  it('経過時間にかかわらず未送信にできない', async () => {
    await seedConnectedDmInbox();
    const key = seedOutbound('unknown', new Date(Date.now() - 180000).toISOString());
    const detail = await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20');
    const body = await detail.json() as { data: { pendingReply: { canResolveNotSent: boolean; serverNow: string; resolveAt: string | null } } };
    expect(body.data.pendingReply.canResolveNotSent).toBe(false);
    expect(body.data.pendingReply.resolveAt).toBeNull();
    expect((await resolveReply(owner, { key, outcome: 'not_sent', reason: '確認' })).status).toBe(409);
    db.raw.prepare('UPDATE instagram_outbound_messages SET created_at=? WHERE idempotency_key=?').run(new Date(Date.now() - 360000).toISOString(), key);
    const after = await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20');
    expect(((await after.json()) as { data: { pendingReply: { canResolveNotSent: boolean } } }).data.pendingReply.canResolveNotSent).toBe(false);
  });

  it('Metaを読めないときは理由があっても結果不明のまま', async () => {
    await seedConnectedDmInbox();
    const key = seedOutbound('unknown', new Date(Date.now() - 360000).toISOString());
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect((await resolveReply(owner, { key, outcome: 'not_sent', reason: '確認' })).status).toBe(502);
    expect((await sendReply(owner, crypto.randomUUID())).status).toBe(409);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key)).toEqual({ status: 'unknown' });
  });

  it('想定外の送り主番号は原因を記録して画面で知らせる', async () => {
    await seedConnectedDmInbox();
    const at = new Date(Date.now() - 360000).toISOString();
    const key = seedOutbound('unknown', at);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{ messages: { data: [{ id: 'x', message: '返信', created_time: at, from: { id: 'unexpected' } }] } }] })));
    const result = await resolveReply(owner, { key, outcome: 'not_sent' });
    expect(result.status).toBe(502);
    expect(await result.text()).toContain('送り主の番号の形');
    const detail = await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20');
    expect(await detail.text()).toContain('送り主の番号の形');
    expect((await resolveReply(owner, { key, outcome: 'not_sent' })).status).toBe(502);
    const evidence = db.raw.prepare('SELECT resolution_evidence FROM instagram_outbound_messages WHERE idempotency_key=?').get(key) as {resolution_evidence:string};
    expect(evidence.resolution_evidence.match(/\[sender_id_mismatch\]/g)).toHaveLength(1);
  });

  it('echoの候補が2件なら更新せず会話に確認を促す', async () => {
    await seedConnectedDmInbox();
    const now = Date.now(), at = new Date(now - 1000).toISOString();
    const first = seedOutbound('not_sent_confirmed', at), second = seedOutbound('unknown', at);
    expect((await postEcho({ time: now })).status).toBe(200);
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(first)).toEqual({ status: 'not_sent_confirmed' });
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(second)).toEqual({ status: 'unknown' });
    const detail = await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20');
    const data = await detail.json() as { data: { reconciliationWarning: string | null } };
    expect(data.data.reconciliationWarning).toContain('確実に照合できない');
  });

  it.each(['window','sender'])('echoの%sが違えば照合しない', async mode => {
    await seedConnectedDmInbox();
    const now = Date.now(), at = new Date(now - 1000).toISOString(), key = seedOutbound('unknown', at);
    await postEcho({ time: mode === 'window' ? now + 360000 : now, sender: mode === 'sender' ? 'other' : '20' });
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key)).toEqual({ status: 'unknown' });
  });

  it('送信記録に無いechoは、Instagramのアプリからの返信として1回だけ会話に出し、取り消されたら消す', async () => {
    await seedConnectedDmInbox();
    const time = Date.now(), outgoing = async () => (await (await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20')).json() as {
      data: { messages: Array<{ content: string; direction: string }> } }).data.messages.filter(message => message.direction === 'outgoing').map(message => message.content);
    await postEcho({ time, text: 'アプリから', mid: 'app-1' });
    await postEcho({ time, text: 'アプリから', mid: 'app-1' });
    expect(await outgoing()).toEqual(['アプリから']);
    await postEcho({ time, mid: 'app-1', deleted: true });
    expect(await outgoing()).toEqual([]);
  });

  it('未送信とした返信が届いていた時、アプリからの返信を再送と数えない', async () => {
    await seedConnectedDmInbox();
    const at = new Date(Date.now() - 600000).toISOString();
    db.raw.prepare("UPDATE instagram_outbound_messages SET status='sent',sent_at=created_at,resolution_evidence='[echo_after_not_sent]' WHERE idempotency_key=?").run(seedOutbound('not_sent_confirmed', at));
    await postEcho({ time: Date.now(), text: 'アプリから', mid: 'app-2' });
    const body = await (await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20')).json() as { data: { lateEchoNotice: string | null } };
    expect(body.data.lateEchoNotice).toBe('未送信とした返信が実際には届いていました。');
  });

  it('echoは同文だけでは送信済みにしない', async () => {
    await seedConnectedDmInbox();
    const now = Date.now(), key = seedOutbound('unknown', new Date(now - 1000).toISOString(), '返信\nです');
    await postEcho({ time: now, text: ' 返信\r\nです ' });
    expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key)).toEqual({ status: 'unknown' });
  });

  it('担当者は送信済みの手動確定もできない', async () => {
    await seedConnectedDmInbox();
    const key = seedOutbound('unknown', new Date(Date.now() - 360000).toISOString());
    expect((await resolveReply(member, { key, outcome: 'sent' })).status).toBe(403);
  });

  it('接続の手動確認で既存の店のecho購読を追加し成功を記録する', async () => {
    await seedConnectedDmInbox();
    const attempts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/refresh_access_token')) return Response.json({ access_token: 'new_token', expires_in: 5184000 });
      if (url.pathname.endsWith('/me/subscribed_apps')) {
        if (init?.method !== 'POST') return Response.json({ data: [{ id: config.META_APP_ID, subscribed_fields: ['messages'] }] });
        attempts.push(url.searchParams.get('subscribed_fields') ?? '');
        return Response.json({ success: true });
      }
      return Response.json({ id: '20', username: 'shop' });
    }));
    const res = await app(owner).request('/api/instagram/refresh?lineAccountId=a1&connectionId=igc-1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(res.status).toBe(200);
    expect(attempts).toEqual(['messages,message_echoes']);
    const list = await app(owner).request('/api/instagram/connections?lineAccountId=a1');
    expect(((await list.json()) as {data: {connections: Array<{echoSubscription:string}>}}).data.connections[0].echoSubscription).toBe('ready');
  });

  it('DB制約で未送信確定時の根拠種別や確認情報のNULL・空文字を拒否する', () => {
    const insertStmt = db.raw.prepare(
      `INSERT INTO instagram_outbound_messages
         (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at,resolved_by_staff_id,resolved_at,resolution_kind,resolution_evidence)
       VALUES (?,'a1','20','customer','owner-1','本文','not_sent_confirmed','2025-05-01T00:00:00.000Z',?,?,?,?)`,
    );
    expect(() => insertStmt.run(crypto.randomUUID(), 'owner-1', '2025-05-01T00:05:00.000Z', null, '根拠あり')).toThrow(/CHECK constraint failed/);
    expect(() => insertStmt.run(crypto.randomUUID(), null, '2025-05-01T00:05:00.000Z', 'reason', '根拠あり')).toThrow(/CHECK constraint failed/);
    expect(() => insertStmt.run(crypto.randomUUID(), 'owner-1', null, 'reason', '根拠あり')).toThrow(/CHECK constraint failed/);
    expect(() => insertStmt.run(crypto.randomUUID(), 'owner-1', '2025-05-01T00:05:00.000Z', 'reason', null)).toThrow(/CHECK constraint failed/);
    expect(() => insertStmt.run(crypto.randomUUID(), 'owner-1', '2025-05-01T00:05:00.000Z', 'reason', '   ')).toThrow(/CHECK constraint failed/);
  });

  it('有効確認の直後にアカウント停止と削除が並行で割り込んだ場合は予約を作らず外部送信も止める', async () => {
    await seedConnectedDmInbox();
    db.raw.prepare("UPDATE line_accounts SET is_default = 0 WHERE id = 'a1'").run();
    const { archiveLineAccount, deactivateLineAccount } = await import('@line-crm/db');
    const originalPrepare = db.db.prepare.bind(db.db);
    let raced = false;
    const prepareSpy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      const stmt = originalPrepare(sql);
      if (!raced && sql.includes('INSERT OR IGNORE INTO instagram_outbound_messages')) {
        raced = true;
        const originalBind = stmt.bind.bind(stmt);
        return {
          ...stmt,
          bind: (...values: unknown[]) => {
            const bound = originalBind(...values);
            const originalRun = bound.run.bind(bound);
            return {
              ...bound,
              run: async () => {
                // 入口の有効確認を通過した直後・送信予約の直前に停止と削除が完了した競合を再現する
                await deactivateLineAccount(db.db, 'a1', { reason: 'manual', detail: '停止' });
                await archiveLineAccount(db.db, 'a1', 'owner-1', 'アカウント削除');
                return originalRun();
              },
            };
          },
        } as D1PreparedStatement;
      }
      return stmt;
    });
    const fetchSpy = vi.fn(async () => Response.json({ message_id: 'should-not-send' }));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const res = await sendReply(owner, crypto.randomUUID(), '競合中の返信');
      expect(raced).toBe(true);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ success: false, error: '停止または削除済みのLINEアカウントからは返信できません。' });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_outbound_messages WHERE line_account_id='a1'").get()).toEqual({ n: 0 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_connections WHERE line_account_id='a1'").get()).toEqual({ n: 0 });
    } finally {
      prepareSpy.mockRestore();
    }
  });

  it.each(['same-worker-archive', 'cross-worker-archive', 'same-worker-deactivate'] as const)(
    '送信予約の成功後・fetch開始前に停止または削除が完了しても(%s)外部送信を始めず予約を残さない',
    async (mode) => {
      await seedConnectedDmInbox();
      db.raw.prepare("UPDATE line_accounts SET is_default = 0 WHERE id = 'a1'").run();
      const { archiveLineAccount, deactivateLineAccount } = await import('@line-crm/db');
      const realDecrypt = instagramService.decryptInstagramCredential;
      let reservedBeforeRace = false;
      const decryptSpy = vi.spyOn(instagramService, 'decryptInstagramCredential').mockImplementation(async (...args) => {
        const pendingBefore = db.raw.prepare(
          "SELECT COUNT(*) AS n FROM instagram_outbound_messages WHERE line_account_id='a1' AND status='pending'",
        ).get() as { n: number };
        reservedBeforeRace = pendingBefore.n === 1;
        const token = await realDecrypt(...args);
        // 予約成功後・トークン保持済み・fetch開始前のタイミングで停止または削除が完了する順序を再現する
        if (mode === 'same-worker-archive') {
          await deactivateLineAccount(db.db, 'a1', { reason: 'manual', detail: '停止' });
          await archiveLineAccount(db.db, 'a1', 'owner-1', 'アカウント削除');
        } else if (mode === 'cross-worker-archive') {
          // 別 Worker が D1 側でアーカイブを完了したケース（同一プロセス内通知なし）を再現する
          db.raw.prepare("UPDATE line_accounts SET is_active=0, archived_at='2026-12-04T00:00:00.000Z' WHERE id='a1'").run();
          db.raw.prepare("DELETE FROM instagram_outbound_messages WHERE line_account_id='a1'").run();
          db.raw.prepare("DELETE FROM instagram_connections WHERE line_account_id='a1'").run();
          db.raw.prepare("DELETE FROM instagram_messages WHERE line_account_id='a1'").run();
        } else {
          await deactivateLineAccount(db.db, 'a1', { reason: 'manual', detail: '停止' });
        }
        return token;
      });
      const fetchSpy = vi.fn(async () => Response.json({ message_id: 'should-not-send' }));
      vi.stubGlobal('fetch', fetchSpy);
      try {
        const res = await sendReply(owner, crypto.randomUUID(), '予約後競合の返信');
        expect(reservedBeforeRace).toBe(true);
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ success: false, error: '停止または削除済みのLINEアカウントからは返信できません。' });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_outbound_messages WHERE line_account_id='a1'").get()).toEqual({ n: 0 });
        if (mode !== 'same-worker-deactivate') {
          expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_connections WHERE line_account_id='a1'").get()).toEqual({ n: 0 });
        }
      } finally {
        decryptSpy.mockRestore();
      }
    },
  );

  it.each(['success', 'failure'] as const)(
    '送信進行中(%s)にアカウント削除が並行完了しても削除を止めず完了後に記録を復活させない',
    async (outcome) => {
      await seedConnectedDmInbox();
      db.raw.prepare("UPDATE line_accounts SET is_default = 0 WHERE id = 'a1'").run();
      const { archiveLineAccount, deactivateLineAccount } = await import('@line-crm/db');
      let observedSignal: AbortSignal | null | undefined;
      const fetchSpy = vi.fn(async (_input: URL | RequestInfo, init?: RequestInit) => {
        observedSignal = init?.signal;
        // 予約作成後・外部送信の進行中にアカウントが停止・削除されても削除は止まらず完了する
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_outbound_messages WHERE line_account_id='a1' AND status='pending'").get()).toEqual({ n: 1 });
        await deactivateLineAccount(db.db, 'a1', { reason: 'manual', detail: '停止' });
        const archived = await archiveLineAccount(db.db, 'a1', 'owner-1', 'アカウント削除');
        expect(archived?.archived_at).toBeTruthy();
        expect(init?.signal?.aborted).toBe(true);
        if (outcome === 'failure') throw new Error('network_timeout');
        return Response.json({ message_id: 'meta-in-flight-1' });
      });
      vi.stubGlobal('fetch', fetchSpy);

      const res = await sendReply(owner, crypto.randomUUID(), '進行中の返信');
      expect(res.status).toBe(outcome === 'success' ? 200 : 502);
      expect(fetchSpy).toHaveBeenCalledOnce();
      expect(observedSignal?.aborted).toBe(true);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_outbound_messages WHERE line_account_id='a1'").get()).toEqual({ n: 0 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_messages WHERE line_account_id='a1'").get()).toEqual({ n: 0 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_connections WHERE line_account_id='a1'").get()).toEqual({ n: 0 });
    },
  );
});

describe('Instagram Webhook 1MB 境界のストリーム検査', () => {
  it('Content-Length が 1MB を超えるときは本文を1チャンクも読まず署名検証の前に 413 を返す', async () => {
    const verifySpy = vi.spyOn(instagramService, 'verifyInstagramSignature');
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(1024));
        controller.close();
      },
    }, { highWaterMark: 0 });
    const request = new Request('http://worker.test/api/instagram/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(1048576 + 1),
        'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    const response = await app().fetch(request);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ success: false, error: 'payload_too_large' });
    expect(pulls).toBe(0);
    expect(verifySpy).not.toHaveBeenCalled();
  });

  it.each([
    ['Content-Length なし', undefined],
    ['Content-Length が偽りの小さい値', '32'],
  ])('%s で本文が 1MB を超えた時点でストリームの読み取りを止めて 413 を返す', async (_label, declaredLength) => {
    const verifySpy = vi.spyOn(instagramService, 'verifyInstagramSignature');
    let pulls = 0;
    let canceled = false;
    const totalChunks = 10;
    const chunkBytes = 256 * 1024; // 4 chunks = 1MB, 5th chunk exceeds 1MB
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(chunkBytes).fill(0x78));
        if (pulls >= totalChunks) controller.close();
      },
      cancel() {
        canceled = true;
      },
    }, { highWaterMark: 0 });
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
    };
    if (declaredLength !== undefined) headers['Content-Length'] = declaredLength;
    const request = new Request('http://worker.test/api/instagram/webhook', {
      method: 'POST',
      headers,
      body: stream,
      duplex: 'half',
    } as RequestInit);

    const response = await app().fetch(request);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ success: false, error: 'payload_too_large' });
    expect(pulls).toBe(5);
    expect(pulls).toBeLessThan(totalChunks);
    expect(canceled).toBe(true);
    expect(verifySpy).not.toHaveBeenCalled();
  });
});

describe('Instagram会話一覧の経路と店の境界', () => {
  it('全IG接続を受信先つきで返し、ページ追加で会話を重複させない', async () => {
    await seedConnectedDmInbox();
    const insert = db.raw.prepare(`INSERT INTO instagram_messages
      (id,line_account_id,instagram_id,sender_id,recipient_id,content,received_at,created_at)
      VALUES (?,'a1','20',?,'20',?,?,?)`);
    for (let n = 0; n < 55; n++) {
      const at = new Date(Date.now() - (n + 1) * 1000).toISOString();
      insert.run(`page-${n}`, `person-${n}`, `問い合わせ${n}`, at, at);
    }
    const first = await app().request('/api/instagram/inbox?lineAccountId=a1');
    expect(first.status).toBe(200);
    const page = await first.json() as { data: { conversations: Array<{ id: string; channel: string; instagramId: string; instagramUsername: string }>; total: number; nextCursor: string } };
    expect(page.data.conversations).toHaveLength(50);
    expect(page.data.total).toBe(56);
    expect(page.data.conversations[0]).toMatchObject({ channel: 'instagram', instagramId: '20', instagramUsername: 'sample_shop' });
    const next = await app().request(`/api/instagram/inbox?lineAccountId=a1&cursor=${encodeURIComponent(page.data.nextCursor)}`);
    const second = await next.json() as { data: { conversations: Array<{ id: string }>; total: number; nextCursor: null } };
    expect(second.data.conversations).toHaveLength(6);
    expect(second.data.total).toBe(56);
    expect(second.data.nextCursor).toBeNull();
    expect(new Set([...page.data.conversations, ...second.data.conversations].map(row => row.id)).size).toBe(56);
    expect((await app().request('/api/instagram/inbox?lineAccountId=a1&cursor=invalid')).status).toBe(400);
  });
  it('別統括の店は一覧・本文・既読・送信・結果確定の直接指定でも返さない', async () => {
    await seedConnectedDmInbox();
    const other = { ...admin, tenantId: 'other-tenant' };
    const paths = [
      ['/api/instagram/inbox?lineAccountId=a1', 'GET'],
      ['/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20', 'GET'],
      ['/api/instagram/conversations/customer/read?lineAccountId=a1&instagramId=20', 'POST'],
      ['/api/instagram/messages/m1/reply?lineAccountId=a1', 'POST'],
      ['/api/instagram/conversations/customer/resolve?lineAccountId=a1&instagramId=20', 'POST'],
    ];
    const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy);
    for (const [path, method] of paths) {
      const response = await app(other).request(path, { method, ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}) });
      expect(response.status).toBe(404);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('受信箱のAPIは連携設定の権限へ委譲しない', async () => {
    const { permissionForApiPath } = await import('../middleware/auth/permissions/auth.js');
    expect(permissionForApiPath('/api/instagram/inbox')).toBe('/chats');
    expect(permissionForApiPath('/api/instagram/conversations/person/read')).toBe('/chats');
    expect(permissionForApiPath('/api/instagram/messages/message/reply')).toBe('/chats');
    expect(permissionForApiPath('/api/instagram/oauth/start')).toBe('/webhooks');
  });
});

it('同じキーの先行送信が予約直前に完了しても成功を再利用し二重送信しない', async () => {
  await seedConnectedDmInbox();
  const key = crypto.randomUUID();
  const original = db.db.prepare.bind(db.db);
  let raced = false;
  vi.spyOn(db.db, 'prepare').mockImplementation(sql => {
    if (!raced && sql.includes('INSERT OR IGNORE INTO instagram_outbound_messages')) {
      raced = true;
      db.raw.prepare(`INSERT INTO instagram_outbound_messages
        (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,meta_message_id,created_at,sent_at)
        VALUES (?,'a1','20','customer','admin-1','在庫がございます','sent','raced-mid',?,?)`).run(key,new Date().toISOString(),new Date().toISOString());
    }
    return original(sql);
  });
  const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy);
  const response = await sendReply(admin, key);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true, data: { messageId: 'raced-mid', replayed: true } });
  expect(fetchSpy).not.toHaveBeenCalled();
});

it('送信取消通知では結果不明を送信済みにしない', async () => {
  await seedConnectedDmInbox();
  const key = seedOutbound('unknown', new Date(Date.now()-1000).toISOString());
  db.raw.prepare('UPDATE instagram_outbound_messages SET meta_message_id=? WHERE idempotency_key=?').run('deleted-mid',key);
  expect((await postEcho({time:Date.now(),mid:'deleted-mid',deleted:true})).status).toBe(200);
  expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key)).toEqual({status:'unknown'});
});

it('90日後に本文を消しても未確定送信の会話を確認できる', async () => {
  await seedConnectedDmInbox();
  seedOutbound('unknown','2020-01-01T00:00:00.000Z');
  db.raw.exec("UPDATE instagram_messages SET created_at='2020-01-01T00:00:00.000Z'");
  await instagramService.purgeInstagramTransientData(db.db);
  const list = await app().request('/api/instagram/inbox?lineAccountId=a1');
  expect((await list.json() as {data:{total:number}}).data.total).toBe(1);
  const detail = await app().request('/api/instagram/conversations/customer?lineAccountId=a1&instagramId=20');
  expect(detail.status).toBe(200);
  const data = (await detail.json() as {data:{messages:unknown[];pendingReply:{content:string;canResolve:boolean}}}).data;
  expect(data.messages).toEqual([]);
  expect(data.pendingReply).toMatchObject({content:'',canResolve:true});
});

it('JSONでない本文と空本文を入力不正として返す', async () => {
  await seedConnectedDmInbox();
  for (const path of ['/api/instagram/messages/m1/reply?lineAccountId=a1','/api/instagram/conversations/customer/resolve?lineAccountId=a1&instagramId=20']) {
    for (const body of [undefined,'invalid']) {
      expect((await app().request(path,{method:'POST',headers:{'Idempotency-Key':crypto.randomUUID(),'Content-Type':'text/plain'},body})).status).toBe(400);
    }
  }
});

it('送信結果不明は要返信の件数と一覧に残す', async () => {
  await seedConnectedDmInbox();
  seedOutbound('unknown',new Date(Date.now()+500).toISOString());
  const { instagramInboxCounts, instagramInboxList } = await import('../services/instagram-inbox-list.js');
  const filters = {accounts:['a1'],staffId:admin.id,query:'',unreadOnly:false};
  expect(await instagramInboxCounts(db.db,filters)).toMatchObject({all:1,reply:1});
  const rows = await instagramInboxList(db.db,{...filters,beforeUnread:null,unreadFirst:false,limit:50,replyOnly:true});
  expect(rows).toHaveLength(1);
  expect(rows[0].lastMessageContent).toBe('送信結果の確認が必要です');
});
