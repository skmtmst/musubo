import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import * as instagramService from '../services/instagram.js';
import { inboundFromMeta } from '../services/instagram-dm-pull.js';
import { chats } from './chats.js';
import { instagram } from './instagram.js';

let db: SqliteD1;

const admin: AuthenticatedStaff = { id: 'admin-1', name: '見本 管理者', role: 'admin', readOnly: false, tenantId: 't1', permissionKeys: [] };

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

const DM_SCOPES = 'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_messages';

function app() {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: db.db, ...config } as Env['Bindings'];
    c.set('staff', admin);
    await next();
  });
    instance.route('/', instagram);
    instance.route('/', chats);
  return instance;
}

async function seedConnection(scopes = DM_SCOPES) {
  const encrypted = await instagramService.encryptInstagramCredential('user_token_mock', config.META_TOKEN_ENCRYPTION_KEY);
  const future = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
  db.raw.prepare(
    `INSERT INTO instagram_connections
       (id,line_account_id,page_id,instagram_id,page_name,username,page_token_encrypted,user_token_encrypted,expires_at,refreshed_at,connected_by,version,scopes,sort_order)
     VALUES ('igc-1','a1','20','20','見本 店舗','sample_shop',?,?,?,?,'admin-1',1,?,0)`,
  ).run(encrypted, encrypted, future, new Date().toISOString(), scopes);
}

const metaConversations = {
  data: [{
    messages: {
      data: [
        { id: 'mid-in-1', message: '在庫はありますか', created_time: '2026-12-14T11:30:00+0000', from: { id: '9001' } },
        { id: 'mid-out-1', message: 'ございます', created_time: '2026-12-14T11:31:00+0000', from: { id: '20' } },
      ],
    },
  }],
};

function openInbox() {
  return app().request('/api/instagram/inbox?lineAccountId=a1');
}

beforeEach(() => {
  db = createTestD1();
  db.raw.exec(
    "INSERT INTO tenants(id,name) VALUES('t1','見本 組織'); INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a1','1','見本 アカウント','','','t1');",
  );
});

afterEach(() => {
  db.raw.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('受信箱を開いたときに、Metaの会話から受け取ったDMを読み込む', () => {
  it('受け取ったDMだけを保存して一覧に出し、店側の送信は受信として保存しない', async () => {
    await seedConnection();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(metaConversations), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await openInbox();
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { total: number } };
    expect(body.data.total).toBe(1);
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]));
    expect(url.hostname).toBe('graph.instagram.com');
    expect(url.pathname).toBe('/v24.0/20/conversations');
    expect(url.searchParams.get('platform')).toBe('instagram');
    expect(url.searchParams.has('access_token')).toBe(false);
    const rows = db.raw.prepare('SELECT id,sender_id,recipient_id,content FROM instagram_messages ORDER BY id').all();
    expect(rows).toEqual([{ id: 'mid-in-1', sender_id: '9001', recipient_id: '20', content: '在庫はありますか' }]);
  });

  it('Workerでは一覧をすぐ返し、読み込みは裏で続けて、次の読み直しで出す', async () => {
    await seedConnection();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(metaConversations), { status: 200 })));
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); }, passThroughOnException() {}, props: {} };
    const first = await app().request('/api/instagram/inbox?lineAccountId=a1', {}, undefined, ctx as never);
    expect(first.status).toBe(200);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    const again = await app().request('/api/instagram/inbox?lineAccountId=a1', {}, undefined, ctx as never);
    expect((await again.json() as { data: { total: number } }).data.total).toBe(1);
  });

  it('1分以内に開き直しても、2回目はMetaへ問い合わせず、同じDMを二重に保存しない', async () => {
    await seedConnection();
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/conversations')) {
        return new Response(JSON.stringify(metaConversations), { status: 200 });
      }
      return new Response(JSON.stringify({ id: '9001', username: 'sakura_pet', profile_pic: 'https://cdn.example.test/p1.jpg' }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    await openInbox();
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBe(2);
    await openInbox();
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst);
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_messages').get() as { n: number }).n).toBe(1);
  });

  it('DMの許可が無い接続では、Metaへ問い合わせない', async () => {
    await seedConnection('instagram_business_basic,instagram_business_content_publish');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await openInbox();
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Metaが失敗しても、受信箱の一覧はそのまま出す', async () => {
    await seedConnection();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await openInbox();
    expect(res.status).toBe(200);
    expect((await res.json() as { data: { total: number } }).data.total).toBe(0);
  });

  it('接続を解除すると、最後に読み込んだ時刻と送り主プロフィールの記録もいっしょに消す', async () => {
    await seedConnection();
    vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/conversations')) {
        return new Response(JSON.stringify(metaConversations), { status: 200 });
      }
      return new Response(JSON.stringify({ id: '9001', username: 'sakura_pet', profile_pic: 'https://cdn.example.test/p1.jpg' }), { status: 200 });
    }));
    await openInbox();
    const keys = () => db.raw.prepare("SELECT key FROM account_settings WHERE key LIKE 'instagram.dm_pulled_at:%'").all();
    expect(keys()).toEqual([{ key: 'instagram.dm_pulled_at:igc-1' }]);
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_sender_profiles').get() as { n: number }).n).toBe(1);
    const res = await app().request('/api/instagram/connection?lineAccountId=a1', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedVersion: 1 }),
    });
    expect(res.status).toBe(200);
    expect(keys()).toEqual([]);
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_messages').get() as { n: number }).n).toBe(0);
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_sender_profiles').get() as { n: number }).n).toBe(0);
  });

  it('2ページ目の読み込みでは、Metaへ問い合わせない', async () => {
    await seedConnection();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const cursor = btoa(JSON.stringify(['a1', new Date().toISOString(), 'x']));
    await app().request(`/api/instagram/inbox?lineAccountId=a1&cursor=${encodeURIComponent(cursor)}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Metaの1件を受信DMとして扱うかの判定', () => {
  it('店側の送信・本文なし・時刻なし・番号の形が違うものは扱わない', () => {
    const base = { id: 'm', message: 'こんにちは', created_time: '2026-12-14T11:30:00+0000', from: { id: '9001' } };
    expect(inboundFromMeta(base, '20')).toEqual({ id: 'm', sender: '9001', text: 'こんにちは', receivedAt: '2026-12-14T11:30:00.000Z' });
    expect(inboundFromMeta({ ...base, from: { id: '20' } }, '20')).toBeNull();
    expect(inboundFromMeta({ ...base, message: '' }, '20')).toBeNull();
    expect(inboundFromMeta({ ...base, created_time: 'x' }, '20')).toBeNull();
    expect(inboundFromMeta({ ...base, from: { id: 'abc' } }, '20')).toBeNull();
  });
});

async function postWebhook(rawObj: unknown) {
  const raw = JSON.stringify(rawObj);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(config.META_APP_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = Array.from(
    new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw))),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
  return app().request('/api/instagram/webhook', {
    method: 'POST',
    headers: { 'X-Hub-Signature-256': `sha256=${signature}` },
    body: raw,
  });
}

describe('送り主の @ユーザー名 とプロフィール写真の保存・更新・検索', () => {
  it('会話APIの from.username と Graph API の写真を保存し、取れない相手だけ Instagramユーザー のままにする', async () => {
    await seedConnection();
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname === '/v24.0/20/conversations') {
        return Response.json({
          data: [
            {
              messages: {
                data: [
                  {
                    id: 'mid-1',
                    message: '予約したいです',
                    created_time: '2026-12-14T12:00:00+0000',
                    from: { id: '9001', username: 'sakura_pet' },
                  },
                ],
              },
            },
            {
              messages: {
                data: [
                  {
                    id: 'mid-2',
                    message: '質問があります',
                    created_time: '2026-12-14T11:00:00+0000',
                    from: { id: '9002' },
                  },
                ],
              },
            },
          ],
        });
      }
      if (url.pathname === '/v24.0/9001') {
        expect(url.searchParams.get('fields')).toBe('name,username,profile_pic');
        return Response.json({
          id: '9001',
          name: 'さくら',
          username: 'sakura_pet',
          profile_pic: 'https://cdn.example.test/sakura.jpg?token=exp1',
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await app().request('/api/chats?channel=instagram&lineAccountId=a1');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ friendId: string; friendName: string; friendPictureUrl: string | null }>;
    };
    expect(body.data).toEqual([
      expect.objectContaining({
        friendId: '9001',
        friendName: '@sakura_pet',
        friendPictureUrl: 'https://cdn.example.test/sakura.jpg?token=exp1',
      }),
      expect.objectContaining({
        friendId: '9002',
        friendName: 'Instagramユーザー',
        friendPictureUrl: null,
      }),
    ]);

    const detail = await app().request('/api/instagram/conversations/9001?lineAccountId=a1&instagramId=20');
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      data: {
        friendName: '@sakura_pet',
        friendPictureUrl: 'https://cdn.example.test/sakura.jpg?token=exp1',
      },
    });

    // 検索欄で @ あり・なし・全角＠・大文字のいずれでもユーザー名を探せ、件数も一致する
    for (const q of ['sakura', '@sakura_pet', '＠SAKURA']) {
      const searched = await app().request(
        `/api/chats?${new URLSearchParams({ channel: 'instagram', lineAccountId: 'a1', q })}`,
      );
      const searchedRows = ((await searched.json()) as { data: Array<{ friendId: string }> }).data;
      expect(searchedRows.map((row) => row.friendId)).toEqual(['9001']);

      const counts = await app().request(
        `/api/chats/quick-counts?${new URLSearchParams({ channel: 'instagram', lineAccountId: 'a1', q })}`,
      );
      expect(((await counts.json()) as { data: { all: number } }).data.all).toBe(1);
    }
  });

  it('Graph API のプロフィール取得が失敗しても会話APIの from.username は保存する', async () => {
    await seedConnection();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | RequestInfo) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/conversations')) {
          return Response.json({
            data: [
              {
                messages: {
                  data: [
                    {
                      id: 'mid-hint',
                      message: '営業時間について',
                      created_time: '2026-12-14T12:00:00+0000',
                      from: { id: '9003', username: 'momo_owner' },
                    },
                  ],
                },
              },
            ],
          });
        }
        return new Response('{"error":{"code":100,"type":"IGApiException"}}', { status: 400 });
      }),
    );

    const res = await openInbox();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { conversations: Array<{ friendName: string; friendPictureUrl: string | null }> };
    };
    expect(body.data.conversations).toEqual([
      expect.objectContaining({ friendName: '@momo_owner', friendPictureUrl: null }),
    ]);
  });

  it('過去の名前が空の会話も次の取り込みで埋め、写真は24時間後に取り直し、失敗時は前の値を保ち写真URLをログに出さない', async () => {
    await seedConnection();
    db.raw
      .prepare(
        `INSERT INTO instagram_messages(id,line_account_id,connection_id,instagram_id,sender_id,recipient_id,content,attachments_json,received_at,created_at)
         VALUES('past-1','a1','igc-1','20','8001','20','過去の質問','[]','2026-12-10T00:00:00.000Z','2026-12-10T00:00:00.000Z')`,
      )
      .run();

    let picUrl = 'https://cdn.example.test/old-avatar.jpg?sig=secret_query_1';
    let failProfile = false;
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/conversations')) {
        return Response.json({ data: [] });
      }
      if (url.pathname === '/v24.0/8001') {
        if (failProfile) {
          return new Response('{"error":{"message":"token_or_url_leak","code":2}}', { status: 500 });
        }
        return Response.json({
          id: '8001',
          name: '過去のお客さま',
          username: 'past_customer',
          profile_pic: picUrl,
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const warnLogs: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...args) => {
      warnLogs.push(args.map(String).join(' '));
    });

    // 1. 過去の会話が次の取り込みで埋まる
    const first = await openInbox();
    const firstRows = ((await first.json()) as {
      data: { conversations: Array<{ friendName: string; friendPictureUrl: string | null }> };
    }).data.conversations;
    expect(firstRows).toEqual([
      expect.objectContaining({
        friendName: '@past_customer',
        friendPictureUrl: 'https://cdn.example.test/old-avatar.jpg?sig=secret_query_1',
      }),
    ]);

    // 2. 写真の保存から24時間未満なら、1分のpull間隔を過ぎてもプロフィールAPIは叩き直さない
    db.raw.prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'").run();
    const profileCallsBefore = fetchMock.mock.calls.filter(([u]) => new URL(String(u)).pathname === '/v24.0/8001').length;
    expect(profileCallsBefore).toBe(1);
    await openInbox();
    const profileCallsWithin24h = fetchMock.mock.calls.filter(([u]) => new URL(String(u)).pathname === '/v24.0/8001').length;
    expect(profileCallsWithin24h).toBe(1);

    // 3. 24時間以上古くなり、取り直しが失敗しても受信箱を止めず前のユーザー名・写真URLを保つ
    const expiredAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    db.raw.prepare("UPDATE instagram_sender_profiles SET picture_fetched_at=? WHERE sender_id='8001'").run(expiredAt);
    db.raw.prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'").run();
    failProfile = true;
    const failedRefresh = await openInbox();
    expect(failedRefresh.status).toBe(200);
    const afterFailedRows = ((await failedRefresh.json()) as {
      data: { conversations: Array<{ friendName: string; friendPictureUrl: string | null }> };
    }).data.conversations;
    expect(afterFailedRows).toEqual([
      expect.objectContaining({
        friendName: '@past_customer',
        friendPictureUrl: 'https://cdn.example.test/old-avatar.jpg?sig=secret_query_1',
      }),
    ]);
    expect(warnLogs.join('\n')).toContain('instagram_sender_profile_fetch_failed');
    expect(warnLogs.join('\n')).not.toContain('old-avatar.jpg');
    expect(warnLogs.join('\n')).not.toContain('secret_query_1');
    expect(warnLogs.join('\n')).not.toContain('token_or_url_leak');
    expect(warnLogs.join('\n')).not.toContain('user_token_mock');

    // 4. 再試行の待ち時間を過ぎた次の取り込みで成功すれば、新しい写真URLと保存時刻に更新される
    failProfile = false;
    picUrl = 'https://cdn.example.test/new-avatar.jpg?sig=fresh_2';
    db.raw.prepare("UPDATE instagram_sender_profiles SET last_failed_at='2020-01-01T00:00:00.000Z' WHERE sender_id='8001'").run();
    db.raw.prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'").run();
    const refreshed = await openInbox();
    const refreshedRows = ((await refreshed.json()) as {
      data: { conversations: Array<{ friendName: string; friendPictureUrl: string | null }> };
    }).data.conversations;
    expect(refreshedRows).toEqual([
      expect.objectContaining({
        friendName: '@past_customer',
        friendPictureUrl: 'https://cdn.example.test/new-avatar.jpg?sig=fresh_2',
      }),
    ]);
  });

  it('Webhook 受信でも送り主のユーザー名と写真を保存し、プロフィール取得が失敗してもDM保存を止めない', async () => {
    await seedConnection();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | RequestInfo) => {
        const url = new URL(String(input));
        if (url.pathname === '/v24.0/9100') {
          return Response.json({
            id: '9100',
            username: 'webhook_sender',
            profile_pic: 'https://cdn.example.test/webhook.jpg',
          });
        }
        return new Response('{}', { status: 503 });
      }),
    );

    const res = await postWebhook({
      object: 'instagram',
      entry: [
        {
          id: '20',
          messaging: [
            {
              sender: { id: '9100' },
              recipient: { id: '20' },
              timestamp: Date.now(),
              message: { mid: 'wh-1', text: 'Webhookからの問い合わせ' },
            },
            {
              sender: { id: '9101' },
              recipient: { id: '20' },
              timestamp: Date.now() - 1000,
              message: { mid: 'wh-2', text: '取得失敗する相手' },
            },
          ],
        },
      ],
    });
    expect(res.status).toBe(200);

    // pullが走らない状態でもWebhook時点で保存済みになっていることを確認する
    db.raw
      .prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('s1','a1','instagram.dm_pulled_at:igc-1',?)")
      .run(new Date().toISOString());
    const inbox = await openInbox();
    const conversations = ((await inbox.json()) as {
      data: { conversations: Array<{ friendId: string; friendName: string; friendPictureUrl: string | null }> };
    }).data.conversations;
    expect(conversations).toEqual([
      expect.objectContaining({
        friendId: '9100',
        friendName: '@webhook_sender',
        friendPictureUrl: 'https://cdn.example.test/webhook.jpg',
      }),
      expect.objectContaining({
        friendId: '9101',
        friendName: 'Instagramユーザー',
        friendPictureUrl: null,
      }),
    ]);
  });

  it('プロフィール取得の最中に接続解除・世代更新・アカウント無効化が起きた場合は、送り主情報を書き戻さない', async () => {
    await seedConnection();
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname === '/v24.0/20/conversations') {
        return Response.json({
          data: [
            {
              messages: {
                data: [
                  {
                    id: 'mid-race-1',
                    message: '解除直前のDM',
                    created_time: '2026-12-14T12:00:00+0000',
                    from: { id: '9200', username: 'before_disconnect' },
                  },
                ],
              },
            },
          ],
        });
      }
      if (url.pathname === '/v24.0/9200') {
        const disconnectRes = await app().request('/api/instagram/connection?lineAccountId=a1', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedVersion: 1 }),
        });
        expect(disconnectRes.status).toBe(200);
        return Response.json({
          id: '9200',
          name: '解除後の遅延応答',
          username: 'resurrected_sender',
          profile_pic: 'https://cdn.example.test/resurrected.jpg',
        });
      }
      if (url.pathname === '/v24.0/9201') {
        // Webhook取得中に接続が更新されてversionが進み、既存プロフィールが消去された状態
        db.raw.prepare('DELETE FROM instagram_sender_profiles').run();
        db.raw.prepare("UPDATE instagram_connections SET version = version + 1 WHERE id = 'igc-1'").run();
        return Response.json({
          id: '9201',
          username: 'stale_version_sender',
          profile_pic: 'https://cdn.example.test/stale.jpg',
        });
      }
      if (url.pathname === '/v24.0/9202') {
        // Webhook取得中にLINEアカウントが停止された状態
        db.raw.prepare('DELETE FROM instagram_sender_profiles').run();
        db.raw.prepare("UPDATE line_accounts SET is_active = 0 WHERE id = 'a1'").run();
        return Response.json({
          id: '9202',
          username: 'inactive_account_sender',
          profile_pic: 'https://cdn.example.test/inactive.jpg',
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. 同期取得中の接続解除
    const res = await openInbox();
    expect(res.status).toBe(200);
    expect(
      db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_sender_profiles').get(),
    ).toEqual({ n: 0 });

    // 2. Webhook取得中の世代更新
    await seedConnection();
    const whVersion = await postWebhook({
      object: 'instagram',
      entry: [{ id: '20', messaging: [{ sender: { id: '9201' }, recipient: { id: '20' }, timestamp: Date.now(), message: { mid: 'wh-race-v', text: '世代競合' } }] }],
    });
    expect(whVersion.status).toBe(200);
    expect(
      db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_sender_profiles').get(),
    ).toEqual({ n: 0 });

    // 3. Webhook取得中のアカウント停止
    const whInactive = await postWebhook({
      object: 'instagram',
      entry: [{ id: '20', messaging: [{ sender: { id: '9202' }, recipient: { id: '20' }, timestamp: Date.now(), message: { mid: 'wh-race-a', text: '停止競合' } }] }],
    });
    expect(whInactive.status).toBe(200);
    expect(
      db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_sender_profiles').get(),
    ).toEqual({ n: 0 });
  });

  it('新しい順の20人が取得に失敗し続けても、失敗時刻を記録して再試行を待たせ21人目以降の古い会話へ順番を回す', async () => {
    await seedConnection();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const baseMs = Date.now();
    const insertMsg = db.raw.prepare(
      `INSERT INTO instagram_messages(id,line_account_id,connection_id,instagram_id,sender_id,recipient_id,content,attachments_json,received_at,created_at)
       VALUES(?,'a1','igc-1','20',?,'20','過去のDM','[]',?,?)`,
    );
    // 7001..7020 が新しい20人（常に失敗）、7021..7025 が古い5人（成功）
    for (let i = 1; i <= 25; i++) {
      const senderId = String(7000 + i);
      const at = new Date(baseMs - i * 60_000).toISOString();
      insertMsg.run(`m-${senderId}`, senderId, at, at);
    }

    const failingSet = new Set(Array.from({ length: 20 }, (_, idx) => String(7001 + idx)));
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/conversations')) {
        return Response.json({ data: [] });
      }
      const senderId = url.pathname.split('/').pop() ?? '';
      if (failingSet.has(senderId)) {
        return new Response('{"error":{"code":100}}', { status: 404 });
      }
      return Response.json({
        id: senderId,
        username: `older_${senderId}`,
        profile_pic: `https://cdn.example.test/${senderId}.jpg`,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1回目の取り込み：新しい20人が試されて失敗する
    expect((await openInbox()).status).toBe(200);

    // 2回目の取り込み（1分間隔経過後）：失敗直後の20人を飛ばし、21〜25人目の古い会話が埋まる
    db.raw
      .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
      .run();
    const second = await openInbox();
    expect(second.status).toBe(200);
    const body = (await second.json()) as {
      data: { conversations: Array<{ friendId: string; friendName: string; friendPictureUrl: string | null }> };
    };
    const olderRows = body.data.conversations.filter((row) => Number(row.friendId) >= 7021);
    expect(olderRows).toHaveLength(5);
    expect(olderRows.map((row) => row.friendName)).toEqual([
      '@older_7021',
      '@older_7022',
      '@older_7023',
      '@older_7024',
      '@older_7025',
    ]);

    // 再試行の待ち時間が過ぎた後は、一時的に失敗していた相手も回復すれば取得される
    failingSet.delete('7001');
    db.raw
      .prepare("UPDATE instagram_sender_profiles SET last_failed_at='2020-01-01T00:00:00.000Z' WHERE sender_id='7001'")
      .run();
    db.raw
      .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
      .run();
    const third = await openInbox();
    const thirdBody = (await third.json()) as {
      data: { conversations: Array<{ friendId: string; friendName: string }> };
    };
    expect(thirdBody.data.conversations.find((row) => row.friendId === '7001')?.friendName).toBe('@older_7001');
  });

  it(
    '同期とWebhookのプロフィール取得は同時実行数を絞った並列と全体時間上限で打ち切り、残りを次の回へ回す',
    async () => {
      await seedConnection();
      const baseMs = Date.now();
      const insertMsg = db.raw.prepare(
        `INSERT INTO instagram_messages(id,line_account_id,connection_id,instagram_id,sender_id,recipient_id,content,attachments_json,received_at,created_at)
         VALUES(?,'a1','igc-1','20',?,'20','速度確認DM','[]',?,?)`,
      );
      for (let i = 1; i <= 12; i++) {
        const senderId = String(6000 + i);
        const at = new Date(baseMs - i * 1_000).toISOString();
        insertMsg.run(`m-${senderId}`, senderId, at, at);
      }

      let delayMs = 800;
      let inFlight = 0;
      let peakInFlight = 0;

      const waitWithAbort = (ms: number, signal?: AbortSignal | null): Promise<void> =>
        new Promise((resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        });

      const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/conversations')) {
          return Response.json({ data: [] });
        }
        const senderId = url.pathname.split('/').pop() ?? '';
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await waitWithAbort(delayMs, init?.signal);
          return Response.json({
            id: senderId,
            username: `parallel_${senderId}`,
            profile_pic: `https://cdn.example.test/${senderId}.jpg`,
          });
        } finally {
          inFlight -= 1;
        }
      });
      vi.stubGlobal('fetch', fetchMock);

      // 1. 同期：12人×800ms を順番に待つと約9.6秒かかるが、並列＋時間上限で短時間に打ち切る
      const syncStartedAt = performance.now();
      const firstSync = await openInbox();
      const syncElapsedMs = performance.now() - syncStartedAt;
      expect(firstSync.status).toBe(200);
      expect(peakInFlight).toBeGreaterThan(1);
      expect(peakInFlight).toBeLessThanOrEqual(4);
      expect(syncElapsedMs).toBeLessThan(3_800);

      const firstBody = (await firstSync.json()) as {
        data: { conversations: Array<{ friendId: string; friendName: string }> };
      };
      const resolvedInFirstSync = firstBody.data.conversations.filter((row) =>
        row.friendName.startsWith('@parallel_60'),
      );
      expect(resolvedInFirstSync.length).toBeGreaterThanOrEqual(4);
      expect(resolvedInFirstSync.length).toBeLessThan(12);
      // 時間上限で次回回しになった相手は失敗扱い（再試行待ち）にしない
      expect(
        db.raw
          .prepare('SELECT COUNT(*) AS n FROM instagram_sender_profiles WHERE last_failed_at IS NOT NULL')
          .get(),
      ).toEqual({ n: 0 });

      // 次の同期で残りの相手がすぐ埋まる
      delayMs = 5;
      db.raw
        .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
        .run();
      const secondSync = await openInbox();
      const secondBody = (await secondSync.json()) as {
        data: { conversations: Array<{ friendId: string; friendName: string }> };
      };
      const resolvedAfterSecondSync = secondBody.data.conversations.filter((row) =>
        row.friendName.startsWith('@parallel_60'),
      );
      expect(resolvedAfterSecondSync).toHaveLength(12);

      // 2. Webhook（複数entryを含む）：同じく並列上限と全体時間上限を守り、残りを次回へ回す
      delayMs = 800;
      inFlight = 0;
      peakInFlight = 0;
      const makeEntryEvents = (startIndex: number, count: number) =>
        Array.from({ length: count }, (_, idx) => {
          const senderId = String(6100 + startIndex + idx);
          return {
            sender: { id: senderId },
            recipient: { id: '20' },
            timestamp: baseMs + idx,
            message: { mid: `wh-par-${senderId}`, text: 'Webhook速度確認' },
          };
        });

      const whStartedAt = performance.now();
      const whRes = await postWebhook({
        object: 'instagram',
        entry: [
          { id: '20', messaging: makeEntryEvents(1, 6) },
          { id: '20', messaging: makeEntryEvents(7, 6) },
        ],
      });
      const whElapsedMs = performance.now() - whStartedAt;
      expect(whRes.status).toBe(200);
      expect(peakInFlight).toBeGreaterThan(1);
      expect(peakInFlight).toBeLessThanOrEqual(4);
      expect(whElapsedMs).toBeLessThan(3_800);

      const resolvedInWebhook = db.raw
        .prepare(
          "SELECT COUNT(*) AS n FROM instagram_sender_profiles WHERE sender_id LIKE '61%' AND username IS NOT NULL",
        )
        .get() as { n: number };
      expect(resolvedInWebhook.n).toBeGreaterThanOrEqual(4);
      expect(resolvedInWebhook.n).toBeLessThan(12);
      expect(
        db.raw
          .prepare('SELECT COUNT(*) AS n FROM instagram_sender_profiles WHERE last_failed_at IS NOT NULL')
          .get(),
      ).toEqual({ n: 0 });

      // Webhookで時間切れになった残りも次の同期で埋まる
      delayMs = 5;
      db.raw
        .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
        .run();
      const thirdSync = await openInbox();
      const thirdSyncBody = (await thirdSync.json()) as {
        data: { conversations: Array<{ friendId: string; friendName: string }> };
      };
      const resolvedWebhookAfterCatchup = thirdSyncBody.data.conversations.filter((row) =>
        row.friendName.startsWith('@parallel_61'),
      );
      expect(resolvedWebhookAfterCatchup).toHaveLength(12);
    },
    25_000,
  );

  it(
    '複数接続で先頭の接続が空または上限いっぱいでも、後の接続の会話取得時間に食われずプロフィールを取得する',
    async () => {
      await seedConnection();
      const token = await instagramService.encryptInstagramCredential(
        'user_token_mock_2',
        config.META_TOKEN_ENCRYPTION_KEY,
      );
      const future = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
      db.raw
        .prepare(
          `INSERT INTO instagram_connections
             (id,line_account_id,page_id,instagram_id,page_name,username,page_token_encrypted,user_token_encrypted,expires_at,refreshed_at,connected_by,version,scopes,sort_order)
           VALUES('igc-2','a1','21','21','Shop2','shop2',?,?,?,?,'admin-1',1,?,1)`,
        )
        .run(token, token, future, new Date().toISOString(), DM_SCOPES);

      let phase: 'empty_first_slow_conv' | 'busy_first_conn' = 'empty_first_slow_conv';
      const sleep = (ms: number, signal?: AbortSignal | null) =>
        new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        });

      const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/v24.0/20/conversations') {
          if (phase === 'empty_first_slow_conv') {
            return Response.json({ data: [] });
          }
          return Response.json({
            data: [
              {
                messages: {
                  data: Array.from({ length: 12 }, (_, idx) => ({
                    id: `mid-conn1-${9501 + idx}`,
                    message: '1店舗目への問い合わせ',
                    created_time: '2026-12-14T12:05:00+0000',
                    from: { id: String(9501 + idx) },
                  })),
                },
              },
            ],
          });
        }
        if (url.pathname === '/v24.0/21/conversations') {
          if (phase === 'empty_first_slow_conv') {
            // 2番目の接続の会話一覧取得だけで2.1秒かかる状態
            await sleep(2_100, init?.signal);
            return Response.json({
              data: [
                {
                  messages: {
                    data: [
                      {
                        id: 'mid-conn2-9401',
                        message: '2店舗目への問い合わせ',
                        created_time: '2026-12-14T12:00:00+0000',
                        from: { id: '9401' },
                      },
                    ],
                  },
                },
              ],
            });
          }
          return Response.json({
            data: [
              {
                messages: {
                  data: [
                    {
                      id: 'mid-conn2-9402',
                      message: '2店舗目への追撃問い合わせ',
                      created_time: '2026-12-14T12:06:00+0000',
                      from: { id: '9402' },
                    },
                  ],
                },
              },
            ],
          });
        }
        const senderId = url.pathname.split('/').pop() ?? '';
        if (senderId.startsWith('95')) {
          await sleep(800, init?.signal);
        }
        return Response.json({
          id: senderId,
          username: `multi_conn_${senderId}`,
          profile_pic: `https://cdn.example.test/${senderId}.jpg`,
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      // 1. 先頭接続が空で、2番目の接続の会話取得に2.1秒かかってもプロフィールを取得できる
      const res = await openInbox();
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: { conversations: Array<{ friendId: string; friendName: string; friendPictureUrl: string | null }> };
      };
      expect(body.data.conversations).toContainEqual(
        expect.objectContaining({
          friendId: '9401',
          friendName: '@multi_conn_9401',
          friendPictureUrl: 'https://cdn.example.test/9401.jpg',
        }),
      );

      // 2. 先頭接続がプロフィール取得の時間上限（2秒）を使い切っても、2番目の接続にも順番が回る
      phase = 'busy_first_conn';
      db.raw
        .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
        .run();
      const secondRes = await openInbox();
      expect(secondRes.status).toBe(200);
      const secondBody = (await secondRes.json()) as {
        data: { conversations: Array<{ friendId: string; friendName: string }> };
      };
      expect(secondBody.data.conversations).toContainEqual(
        expect.objectContaining({
          friendId: '9402',
          friendName: '@multi_conn_9402',
        }),
      );
    },
    20_000,
  );

  it('Graph APIが id だけ（名前・写真なし）や名前なし応答を返す20人が続いても、待ち時間を付けて21人目以降を埋める', async () => {
    await seedConnection();
    const baseMs = Date.now();
    const insertMsg = db.raw.prepare(
      `INSERT INTO instagram_messages(id,line_account_id,connection_id,instagram_id,sender_id,recipient_id,content,attachments_json,received_at,created_at)
       VALUES(?,'a1','igc-1','20',?,'20','名前なし応答の確認','[]',?,?)`,
    );
    for (let i = 1; i <= 25; i++) {
      const senderId = String(8000 + i);
      const at = new Date(baseMs - i * 60_000).toISOString();
      insertMsg.run(`m-${senderId}`, senderId, at, at);
    }

    const callCountBySender = new Map<string, number>();
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/conversations')) {
        return Response.json({ data: [] });
      }
      const senderId = url.pathname.split('/').pop() ?? '';
      callCountBySender.set(senderId, (callCountBySender.get(senderId) ?? 0) + 1);
      const num = Number(senderId);
      if (num >= 8001 && num <= 8015) {
        // id だけが返り、名前も写真も無い応答
        return Response.json({ id: senderId });
      }
      if (num >= 8016 && num <= 8020) {
        // 写真だけ返り、名前が無い応答
        return Response.json({
          id: senderId,
          profile_pic: `https://cdn.example.test/${senderId}.jpg`,
        });
      }
      return Response.json({
        id: senderId,
        username: `backfill_${senderId}`,
        profile_pic: `https://cdn.example.test/${senderId}.jpg`,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1回目の同期：新しい20人（8001..8020）を問い合わせる
    expect((await openInbox()).status).toBe(200);

    // 2回目の同期：名前が取れなかった20人は待ち時間に入り、21〜25人目が埋まる
    db.raw
      .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
      .run();
    const second = await openInbox();
    expect(second.status).toBe(200);
    const body = (await second.json()) as {
      data: { conversations: Array<{ friendId: string; friendName: string; friendPictureUrl: string | null }> };
    };

    const byId = new Map(body.data.conversations.map((row) => [row.friendId, row]));
    for (let i = 1; i <= 15; i++) {
      const senderId = String(8000 + i);
      expect(byId.get(senderId)).toMatchObject({
        friendName: 'Instagramユーザー',
        friendPictureUrl: null,
      });
      expect(callCountBySender.get(senderId)).toBe(1);
    }
    for (let i = 16; i <= 20; i++) {
      const senderId = String(8000 + i);
      expect(byId.get(senderId)).toMatchObject({
        friendName: 'Instagramユーザー',
        friendPictureUrl: `https://cdn.example.test/${senderId}.jpg`,
      });
      expect(callCountBySender.get(senderId)).toBe(1);
    }
    expect(
      [8021, 8022, 8023, 8024, 8025].map((num) => byId.get(String(num))?.friendName),
    ).toEqual([
      '@backfill_8021',
      '@backfill_8022',
      '@backfill_8023',
      '@backfill_8024',
      '@backfill_8025',
    ]);
  });

  it(
    '16接続・各12人・応答0.8秒でも1回の同期のプロフィール取得は全体時間上限内に収まり、2〜3回の同期で全接続へ順番が回る',
    async () => {
      const token = await instagramService.encryptInstagramCredential(
        'user_token_many',
        config.META_TOKEN_ENCRYPTION_KEY,
      );
      const future = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
      const nowIso = new Date().toISOString();
      const insertConn = db.raw.prepare(
        `INSERT INTO instagram_connections
           (id,line_account_id,page_id,instagram_id,page_name,username,page_token_encrypted,user_token_encrypted,expires_at,refreshed_at,connected_by,version,scopes,sort_order)
         VALUES (?,'a1',?,?,?,?,?,?,?,?,'admin-1',1,?,?)`,
      );
      for (let c = 1; c <= 16; c++) {
        const igId = String(200 + c);
        insertConn.run(
          `igc-many-${c}`,
          igId,
          igId,
          `Shop${c}`,
          `shop_${c}`,
          token,
          token,
          future,
          nowIso,
          DM_SCOPES,
          c,
        );
      }

      let syncTurn = 0;
      let inFlight = 0;
      let peakInFlight = 0;
      const waitWithAbort = (ms: number, signal?: AbortSignal | null) =>
        new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        });

      const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(String(input));
        const convMatch = /^\/v24\.0\/(\d+)\/conversations$/.exec(url.pathname);
        if (convMatch) {
          if (syncTurn > 1) {
            return Response.json({ data: [] });
          }
          const igNum = Number(convMatch[1]);
          return Response.json({
            data: [
              {
                messages: {
                  data: Array.from({ length: 12 }, (_, idx) => {
                    const senderId = String(igNum * 1_000 + idx + 1);
                    return {
                      id: `mid-${igNum}-${idx + 1}`,
                      message: '在庫確認',
                      created_time: '2026-12-14T12:00:00+0000',
                      from: { id: senderId },
                    };
                  }),
                },
              },
            ],
          });
        }
        const senderId = url.pathname.split('/').pop() ?? '';
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await waitWithAbort(800, init?.signal);
          return Response.json({
            id: senderId,
            username: `many_${senderId}`,
            profile_pic: `https://cdn.example.test/${senderId}.jpg`,
          });
        } finally {
          inFlight -= 1;
        }
      });
      vi.stubGlobal('fetch', fetchMock);

      let resolvedConnectionCount = 0;
      while (syncTurn < 3 && resolvedConnectionCount < 16) {
        if (syncTurn > 0) {
          db.raw
            .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
            .run();
        }
        syncTurn += 1;
        const startedAt = performance.now();
        const res = await openInbox();
        const elapsedMs = performance.now() - startedAt;
        expect(res.status).toBe(200);
        expect(elapsedMs).toBeLessThan(10_500);

        if (syncTurn === 1) {
          // 会話の取り込み自体は16接続すべて（192件）完了している
          expect(
            db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_messages').get(),
          ).toEqual({ n: 16 * 12 });
        }

        resolvedConnectionCount = (
          db.raw
            .prepare(
              'SELECT COUNT(DISTINCT instagram_id) AS n FROM instagram_sender_profiles WHERE username IS NOT NULL',
            )
            .get() as { n: number }
        ).n;
      }

      expect(peakInFlight).toBeGreaterThan(1);
      expect(peakInFlight).toBeLessThanOrEqual(4);
      expect(syncTurn).toBeGreaterThanOrEqual(2);
      expect(syncTurn).toBeLessThanOrEqual(3);
      expect(resolvedConnectionCount).toBe(16);
    },
    45_000,
  );

  it(
    '会話取り込みが遅い複数接続でもfrom.usernameはその場で保存し、プロフィール取得は25秒までの残り時間で打ち切る',
    async () => {
      await seedConnection();
      const token = await instagramService.encryptInstagramCredential(
        'user_token_slow_conv',
        config.META_TOKEN_ENCRYPTION_KEY,
      );
      const future = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
      const nowIso = new Date().toISOString();
      const insertConn = db.raw.prepare(
        `INSERT INTO instagram_connections
           (id,line_account_id,page_id,instagram_id,page_name,username,page_token_encrypted,user_token_encrypted,expires_at,refreshed_at,connected_by,version,scopes,sort_order)
         VALUES (?,'a1',?,?,?,?,?,?,?,?,'admin-1',1,?,?)`,
      );
      insertConn.run('igc-2', '21', '21', 'Shop2', 'shop_2', token, token, future, nowIso, DM_SCOPES, 1);
      insertConn.run('igc-3', '22', '22', 'Shop3', 'shop_3', token, token, future, nowIso, DM_SCOPES, 2);

      const realPerfNow = performance.now.bind(performance);
      let simulatedOffsetMs = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => realPerfNow() + simulatedOffsetMs);

      let syncPhase: 'over_25s' | 'remaining_1200ms' = 'over_25s';
      let usernameSavedBeforeConn2Finished: unknown = null;
      let usernameSavedBeforeConn3Finished: unknown = null;
      let profileApiCalls = 0;

      const waitWithAbort = (ms: number, signal?: AbortSignal | null) =>
        new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        });

      const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/v24.0/20/conversations') {
          if (syncPhase === 'over_25s') {
            simulatedOffsetMs += 11_000;
            return Response.json({
              data: [
                {
                  messages: {
                    data: [
                      {
                        id: 'mid-20-hint',
                        message: '予約したいです',
                        created_time: '2026-12-14T12:00:00+0000',
                        from: { id: '9601', username: 'immediate_shop1' },
                      },
                      {
                        id: 'mid-20-nohint',
                        message: '空いていますか',
                        created_time: '2026-12-14T12:01:00+0000',
                        from: { id: '9602' },
                      },
                    ],
                  },
                },
              ],
            });
          }
          simulatedOffsetMs += 23_800;
          return Response.json({
            data: [
              {
                messages: {
                  data: Array.from({ length: 12 }, (_, idx) => ({
                    id: `mid-20-par-${idx + 1}`,
                    message: '残り時間の確認',
                    created_time: '2026-12-14T12:05:00+0000',
                    from: { id: String(9611 + idx) },
                  })),
                },
              },
            ],
          });
        }
        if (url.pathname === '/v24.0/21/conversations') {
          if (syncPhase === 'over_25s') {
            // 2接続目の会話取得が始まった時点で、1接続目の from.username は既にDBへ保存済みであること
            usernameSavedBeforeConn2Finished = db.raw
              .prepare("SELECT username FROM instagram_sender_profiles WHERE instagram_id='20' AND sender_id='9601'")
              .get();
            simulatedOffsetMs += 11_000;
            return Response.json({
              data: [
                {
                  messages: {
                    data: [
                      {
                        id: 'mid-21-hint',
                        message: '店舗2への連絡',
                        created_time: '2026-12-14T12:02:00+0000',
                        from: { id: '9603', username: 'immediate_shop2' },
                      },
                    ],
                  },
                },
              ],
            });
          }
          return Response.json({ data: [] });
        }
        if (url.pathname === '/v24.0/22/conversations') {
          if (syncPhase === 'over_25s') {
            // 3接続目の会話取得が始まった時点で、2接続目の from.username も既にDBへ保存済みであること
            usernameSavedBeforeConn3Finished = db.raw
              .prepare("SELECT username FROM instagram_sender_profiles WHERE instagram_id='21' AND sender_id='9603'")
              .get();
            simulatedOffsetMs += 11_000;
          }
          return Response.json({ data: [] });
        }

        profileApiCalls += 1;
        const senderId = url.pathname.split('/').pop() ?? '';
        await waitWithAbort(800, init?.signal);
        return Response.json({
          id: senderId,
          username: `fetched_${senderId}`,
          profile_pic: `https://cdn.example.test/${senderId}.jpg`,
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      // 1. 3接続×11秒（合計33秒）かかった場合：ヒントは各接続の直後に保存され、プロフィールAPIは呼ばず次回へ回す
      const firstRes = await openInbox();
      expect(firstRes.status).toBe(200);
      expect(usernameSavedBeforeConn2Finished).toEqual({ username: 'immediate_shop1' });
      expect(usernameSavedBeforeConn3Finished).toEqual({ username: 'immediate_shop2' });
      expect(profileApiCalls).toBe(0);

      const firstBody = (await firstRes.json()) as {
        data: { conversations: Array<{ friendId: string; friendName: string }> };
      };
      expect(firstBody.data.conversations.find((r) => r.friendId === '9601')?.friendName).toBe('@immediate_shop1');
      expect(firstBody.data.conversations.find((r) => r.friendId === '9603')?.friendName).toBe('@immediate_shop2');

      // 2. 会話取り込みに23.8秒かかり残り約1.2秒の場合：8秒や接続別2秒ではなく残り1.2秒で打ち切る
      syncPhase = 'remaining_1200ms';
      simulatedOffsetMs = 0;
      profileApiCalls = 0;
      db.raw
        .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
        .run();
      const realStart = realPerfNow();
      const secondRes = await openInbox();
      const realElapsedMs = realPerfNow() - realStart;
      expect(secondRes.status).toBe(200);
      // 接続別2秒上限のままなら約2.0秒かかるが、25秒までの残り1.2秒で打ち切るため1.7秒未満で終わる
      expect(realElapsedMs).toBeLessThan(1_750);
      const fetched961x = (
        db.raw
          .prepare(
            "SELECT COUNT(*) AS n FROM instagram_sender_profiles WHERE sender_id >= '9611' AND sender_id <= '9622' AND username IS NOT NULL",
          )
          .get() as { n: number }
      ).n;
      expect(fetched961x).toBe(4);
    },
    15_000,
  );

  it('古い写真取得日時と新しい失敗日時が両方ある接続では新しいほうを最終試行日時として扱い、先頭に居座らせない', async () => {
    await seedConnection();
    const token = await instagramService.encryptInstagramCredential(
      'user_token_order',
      config.META_TOKEN_ENCRYPTION_KEY,
    );
    const baseMs = Date.now();
    const future = new Date(baseMs + 30 * 86400 * 1000).toISOString();
    const nowIso = new Date(baseMs).toISOString();
    const insertConn = db.raw.prepare(
      `INSERT INTO instagram_connections
         (id,line_account_id,page_id,instagram_id,page_name,username,page_token_encrypted,user_token_encrypted,expires_at,refreshed_at,connected_by,version,scopes,sort_order)
       VALUES (?,'a1',?,?,?,?,?,?,?,?,'admin-1',1,?,?)`,
    );
    insertConn.run('igc-2', '21', '21', 'Shop2', 'shop_2', token, token, future, nowIso, DM_SCOPES, 1);
    insertConn.run('igc-3', '22', '22', 'Shop3', 'shop_3', token, token, future, nowIso, DM_SCOPES, 2);

    const fiveDaysAgoIso = new Date(baseMs - 5 * 86400 * 1000).toISOString();
    const oneDayAgoIso = new Date(baseMs - 1 * 86400 * 1000).toISOString();
    const oneMinuteAgoIso = new Date(baseMs - 60_000).toISOString();

    const insertProfile = db.raw.prepare(
      `INSERT INTO instagram_sender_profiles
         (line_account_id,instagram_id,sender_id,username,name,picture_url,picture_fetched_at,last_failed_at,updated_at)
       VALUES ('a1',?,?,?,?,?,?,?,?)`,
    );
    // 接続1（20）：写真は5日前だが、1分前に再取得失敗したばかり（最終試行＝1分前）
    insertProfile.run(
      '20',
      '9700',
      'old_pic_recent_fail',
      null,
      'https://cdn.example.test/9700.jpg',
      fiveDaysAgoIso,
      oneMinuteAgoIso,
      fiveDaysAgoIso,
    );
    // 接続2（21）：最終試行は1日前（失敗なし）
    insertProfile.run(
      '21',
      '9800',
      'one_day_ago_ok',
      null,
      'https://cdn.example.test/9800.jpg',
      oneDayAgoIso,
      null,
      oneDayAgoIso,
    );
    // 接続3（22）：ヒント行のみ（picture_fetched_at も last_failed_at も NULL ＝ 外部APIは未試行）
    insertProfile.run('22', '9900', 'hint_only_untried', null, null, null, null, nowIso);

    const insertMsg = db.raw.prepare(
      `INSERT INTO instagram_messages(id,line_account_id,connection_id,instagram_id,sender_id,recipient_id,content,attachments_json,received_at,created_at)
       VALUES(?,'a1',?,?,?,?, '順序確認', '[]', ?, ?)`,
    );
    insertMsg.run('m-9701', 'igc-1', '20', '9701', '20', nowIso, nowIso);
    insertMsg.run('m-9801', 'igc-2', '21', '9801', '21', nowIso, nowIso);
    insertMsg.run('m-9901', 'igc-3', '22', '9901', '22', nowIso, nowIso);

    const realPerfNow = performance.now.bind(performance);
    let simulatedOffsetMs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => realPerfNow() + simulatedOffsetMs);

    const requestedSenders: string[] = [];
    const waitWithAbort = (ms: number, signal?: AbortSignal | null) =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/v24.0/20/conversations') {
          // 残り時間を約0.9秒に絞り、遅い接続1が先頭に来ると後ろの接続まで回らない条件にする
          simulatedOffsetMs += 24_100;
          return Response.json({ data: [] });
        }
        if (url.pathname.endsWith('/conversations')) {
          return Response.json({ data: [] });
        }
        const senderId = url.pathname.split('/').pop() ?? '';
        requestedSenders.push(senderId);
        if (senderId === '9701') {
          await waitWithAbort(1_200, init?.signal);
        }
        return Response.json({
          id: senderId,
          username: `ordered_${senderId}`,
          profile_pic: `https://cdn.example.test/${senderId}.jpg`,
        });
      }),
    );

    const res = await openInbox();
    expect(res.status).toBe(200);
    // 未試行の接続3（9901）→ 1日前の接続2（9801）→ 1分前に失敗した接続1（9701）の順に試されること
    expect(requestedSenders.slice(0, 2)).toEqual(['9901', '9801']);

    const body = (await res.json()) as {
      data: { conversations: Array<{ friendId: string; friendName: string }> };
    };
    expect(body.data.conversations.find((r) => r.friendId === '9901')?.friendName).toBe('@ordered_9901');
    expect(body.data.conversations.find((r) => r.friendId === '9801')?.friendName).toBe('@ordered_9801');
  });

  it('候補を調べるDB待ちで25秒の固定期限を過ぎた場合はプロフィールAPIを呼ばず、期限手前でもDB待ち分を差し引いた残り時間で打ち切る', async () => {
    await seedConnection();

    const realPerfNow = performance.now.bind(performance);
    let simulatedOffsetMs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => realPerfNow() + simulatedOffsetMs);

    let dbLookupDelayMs = 1_500;
    let convDelayMs = 24_000;
    const origPrepare = db.db.prepare.bind(db.db);
    vi.spyOn(db.db, 'prepare').mockImplementation((query: string) => {
      // 候補抽出のDB問い合わせ（WITH senders AS ...）で時計を進めてDB待ちを模擬する
      if (query.includes('WITH senders AS')) {
        simulatedOffsetMs += dbLookupDelayMs;
      }
      return origPrepare(query);
    });

    let profileApiCalls = 0;
    const waitWithAbort = (ms: number, signal?: AbortSignal | null) =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });

    let syncRound = 1;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/v24.0/20/conversations') {
          simulatedOffsetMs += convDelayMs;
          if (syncRound === 1) {
            return Response.json({
              data: [
                {
                  messages: {
                    data: [
                      {
                        id: 'mid-deadline-1',
                        message: '期限超過テスト1',
                        created_time: '2026-12-14T12:00:00+0000',
                        from: { id: '9951' },
                      },
                      {
                        id: 'mid-deadline-2',
                        message: '期限超過テスト2',
                        created_time: '2026-12-14T12:01:00+0000',
                        from: { id: '9952' },
                      },
                    ],
                  },
                },
              ],
            });
          }
          return Response.json({
            data: [
              {
                messages: {
                  data: Array.from({ length: 8 }, (_, idx) => ({
                    id: `mid-deadline-r2-${idx + 1}`,
                    message: '残り時間再計算テスト',
                    created_time: '2026-12-14T12:05:00+0000',
                    from: { id: String(9961 + idx) },
                  })),
                },
              },
            ],
          });
        }

        profileApiCalls += 1;
        const senderId = url.pathname.split('/').pop() ?? '';
        await waitWithAbort(800, init?.signal);
        return Response.json({
          id: senderId,
          username: `deadline_${senderId}`,
          profile_pic: `https://cdn.example.test/${senderId}.jpg`,
        });
      }),
    );

    // 1. 会話取得24.0秒＋候補調査DB待ち1.5秒＝25.5秒で固定期限（25秒）を過ぎたため、APIは1回も呼ばない
    const firstRes = await openInbox();
    expect(firstRes.status).toBe(200);
    expect(profileApiCalls).toBe(0);

    // 2. 会話取得23.0秒＋候補調査DB待ち0.9秒＝23.9秒（残り1.1秒）では、1波目（0.8秒・4人）だけ完了し2波目は期限で止まる
    syncRound = 2;
    simulatedOffsetMs = 0;
    convDelayMs = 23_000;
    dbLookupDelayMs = 900;
    profileApiCalls = 0;
    db.raw
      .prepare("UPDATE account_settings SET value='2020-01-01T00:00:00.000Z' WHERE key LIKE 'instagram.dm_pulled_at:%'")
      .run();

    const realStarted = realPerfNow();
    const secondRes = await openInbox();
    const realElapsedMs = realPerfNow() - realStarted;
    expect(secondRes.status).toBe(200);
    expect(realElapsedMs).toBeLessThan(1_550);
    const resolvedCount = (
      db.raw
        .prepare("SELECT COUNT(*) AS n FROM instagram_sender_profiles WHERE username IS NOT NULL")
        .get() as { n: number }
    ).n;
    expect(resolvedCount).toBe(4);
  });
});
