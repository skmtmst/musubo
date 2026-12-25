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
});

describe('Instagramのアプリから返した返信を読み込む', () => {
  // 90日の保管期間に左右されないよう、見本の会話と同じころの時計にする。
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T03:00:00.000Z') }); });
  afterEach(() => { vi.useRealTimers(); });
  const stub = (data: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data), { status: 200 })));
  const detail = async () => (await (await app().request('/api/instagram/conversations/9001?lineAccountId=a1&instagramId=20')).json() as {
    data: { messages: Array<{ content: string; direction: string }> } }).data.messages.map(({ content, direction }) => [direction, content]);
  const outbound = () => (db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_outbound_messages').get() as { n: number }).n;
  const reopen = async () => { db.raw.exec("DELETE FROM account_settings WHERE key LIKE 'instagram.dm_pulled_at:%'"); await openInbox(); };
  const seedSent = (status: string, content: string, at: string, mid: string | null) => db.raw.prepare(`INSERT INTO instagram_outbound_messages
    (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,meta_message_id,created_at,sent_at) VALUES(?,'a1','20','9001','admin-1',?,?,?,?,?)`)
    .run(crypto.randomUUID(), content, status, mid, at, status === 'sent' ? at : null);

  it('会話に時刻の順で並び、読み直しても二重にならず、返信待ちから外れる', async () => {
    await seedConnection(); stub(metaConversations);
    await openInbox();
    expect(await detail()).toEqual([['incoming', '在庫はありますか'], ['outgoing', 'ございます']]);
    await reopen();
    expect(outbound()).toBe(1);
    const body = await (await app().request('/api/instagram/inbox?lineAccountId=a1&view=reply')).json() as { data: { counts?: { reply: number } } };
    if (body.data.counts) expect(body.data.counts.reply).toBe(0);
  });

  it('musuboから送った返信は、番号が同じなら二重に出さない', async () => {
    await seedConnection(); stub(metaConversations);
    seedSent('sent', 'ございます', '2026-12-14T11:31:00.000Z', 'mid-out-1');
    await openInbox();
    expect((await detail()).filter(([direction]) => direction === 'outgoing')).toHaveLength(1);
  });

  it.each([['結果不明', 'unknown'], ['番号の無い送信済み', 'sent']])('%sの返信と同じ文・同じころなら、同じ返信かもしれないので足さない', async (_name, status) => {
    await seedConnection(); stub(metaConversations);
    seedSent(status, 'ございます', '2026-12-14T11:30:59.000Z', null);
    await openInbox();
    expect(outbound()).toBe(1);
  });

  it('musuboから送っている最中は見送り、次の読み込みで拾う', async () => {
    await seedConnection(); stub(metaConversations);
    seedSent('pending', '別の文', new Date().toISOString(), null);
    await openInbox();
    expect(outbound()).toBe(1);
    db.raw.exec("UPDATE instagram_outbound_messages SET status='sent',meta_message_id='mid-other',sent_at=created_at");
    await reopen();
    expect(outbound()).toBe(2);
  });

  it('写真だけの返信は場所を示す言葉で出し、お客さまのDMが無い会話は作らない', async () => {
    await seedConnection();
    stub({ data: [
      { messages: { data: [metaConversations.data[0].messages.data[0], { id: 'mid-photo', message: '', created_time: '2026-12-14T11:32:00+0000', from: { id: '20' } }] } },
      { participants: { data: [{ id: '20' }, { id: '9002' }] }, messages: { data: [{ id: 'mid-first', message: 'はじめまして', created_time: '2026-12-14T11:33:00+0000', from: { id: '20' } }] } },
    ] });
    await openInbox();
    expect(await detail()).toEqual([['incoming', '在庫はありますか'], ['outgoing', '添付ファイル（Instagramで確認）']]);
    expect(outbound()).toBe(1);
  });

  it('保管期間（90日）を過ぎた返信は、会話を読み直しても戻さない', async () => {
    await seedConnection(); stub(metaConversations);
    vi.setSystemTime(new Date('2027-03-20T03:00:00.000Z'));
    await openInbox();
    expect(outbound()).toBe(0);
  });
});
