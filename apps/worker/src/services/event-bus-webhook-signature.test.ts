/** 自動配信 Webhook も復号済みの鍵で署名することを、実復号と実 deliverWebhook の送信ヘッダから確かめる。署名入力は時刻・イベント ID・本文とし、共通の封筒を使う。 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const { KEY } = vi.hoisted(() => ({
  KEY: 'DRQbIikwNz5FTFNaYWhvdn2Ei5KZoKeutbzDytHY3-Y',
}));

vi.mock('cloudflare:workers', () => ({ env: { LINE_CREDENTIAL_ENCRYPTION_KEY: KEY } }));

vi.mock('@line-crm/line-sdk', () => ({
  LineClient: vi.fn().mockImplementation(function () { return ({
    replyMessage: vi.fn().mockResolvedValue(undefined),
    pushMessage: vi.fn().mockResolvedValue(undefined),
  }); }),
}));

import { fireEvent } from './event-bus.js';
import { encryptWebhookSecret } from '@line-crm/db';

const ACCOUNT = 'acc-1';
const SECRET = 'e'.repeat(32);

interface Written { sql: string; binds: unknown[] }

/** outgoing_webhooks の1行だけを返す最小の D1。他の問い合わせは空。 */
function dbWith(row: Record<string, unknown>, written: Written[] = []): D1Database {
  return {
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) { written.push({ sql, binds }); return this; },
        async all<T>(): Promise<{ results: T[] }> {
          if (sql.includes('FROM outgoing_webhooks')) return { results: [row as T] };
          return { results: [] };
        },
        async first<T>(): Promise<T | null> {
          // 記録の作成は「入れて読み直す」ので、読み直しに1行返す。
          if (sql.includes('FROM webhook_interaction_logs')) {
            return { id: 'wi-1', line_account_id: ACCOUNT, status: 'pending' } as T;
          }
          return null;
        },
        async run(): Promise<{ success: true }> { return { success: true }; },
      };
    },
  } as unknown as D1Database;
}

function captureFetch(): { headers: () => Record<string, string>; body: () => string; calls: () => number } {
  let seenHeaders: Record<string, string> = {};
  let seenBody = '';
  let count = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    // 送り先の名前引きは外へ出さず、公開IPを返す決め打ちにする。
    if (href.includes('dns.google') || href.includes('cloudflare-dns')) {
      return new Response(JSON.stringify({
        Status: 0,
        Answer: [{ name: 'hooks.example.com.', type: 1, TTL: 60, data: '93.184.216.34' }],
      }), { status: 200 });
    }
    count++;
    seenHeaders = (init?.headers ?? {}) as Record<string, string>;
    seenBody = String(init?.body ?? '');
    return new Response('', { status: 200 });
  }));
  return { headers: () => seenHeaders, body: () => seenBody, calls: () => count };
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return Array.from(new Uint8Array(signature)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function webhookRow(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'wh-1', name: '外部連携', url: 'https://hooks.example.com/events',
    event_types: '["*"]', secret: null, secret_encrypted: null,
    is_active: 1, max_retries: 0, consecutive_failures: 0, last_failed_at: null,
    line_account_id: ACCOUNT, created_at: '2026-05-08', updated_at: '2026-05-08',
    ...overrides,
  };
}

describe('#650 event-bus の外向きWebhookは暗号文でも署名する', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('平文列がNULLで暗号文だけの行でも X-Harness-Signature が付き、本文は共通封筒', async () => {
    const encrypted = await encryptWebhookSecret(SECRET, { current: KEY });
    const seen = captureFetch();
    await fireEvent(
      dbWith(webhookRow({ secret: null, secret_encrypted: encrypted })),
      'friend_added',
      { friendId: 'friend-1' },
      undefined,
      ACCOUNT,
    );
    expect(seen.calls()).toBe(1);
    const headers = seen.headers();
    // 署名入力は「時刻.イベントID.生の本文」。封筒の id とヘッダの値は一致する。
    expect(headers['X-Harness-Event-Id']).toBeDefined();
    expect(headers['X-Harness-Timestamp']).toMatch(/^\d{10}$/);
    expect(headers['X-Harness-Signature']).toBe(
      `v1=${await hmacHex(SECRET, `${headers['X-Harness-Timestamp']}.${headers['X-Harness-Event-Id']}.${seen.body()}`)}`,
    );
    const envelope = JSON.parse(seen.body()) as Record<string, unknown>;
    expect(envelope).toMatchObject({ type: 'friend_added', account_id: ACCOUNT, attempt: 1 });
    expect(envelope.id).toBe(headers['X-Harness-Event-Id']);
    expect(typeof envelope.occurred_at).toBe('string');
    // 内部の会話資材（replyToken など）は封筒に入れない。
    expect(seen.body()).not.toContain('replyToken');
  });

  it('復号できない行は署名なしで送らず、失敗として記録する(fail-closed)', async () => {
    const seen = captureFetch();
    const written: Written[] = [];
    await fireEvent(
      dbWith(webhookRow({ secret: null, secret_encrypted: 'k000000000000.v1.zzz.zzz' }), written),
      'friend_added',
      { friendId: 'friend-1' },
      undefined,
      ACCOUNT,
    );
    // 送っていない。
    expect(seen.calls()).toBe(0);
    // 黙って捨てず、失敗として台帳に残す。
    const finished = written.filter((w) => w.sql.includes('UPDATE webhook_interaction_logs'));
    expect(finished.length).toBe(1);
    expect(finished[0].binds[0]).toBe('failed');
    // 台帳にも要求本文にも秘密値・暗号文を書かない。
    for (const w of written) {
      expect(JSON.stringify(w.binds)).not.toContain(SECRET);
      expect(JSON.stringify(w.binds)).not.toContain('k000000000000.v1.zzz.zzz');
    }
  });

  it('旧平文だけの行は従来どおり平文で署名する(後方互換)', async () => {
    const seen = captureFetch();
    await fireEvent(
      dbWith(webhookRow({ secret: SECRET, secret_encrypted: null })),
      'friend_added',
      { friendId: 'friend-1' },
      undefined,
      ACCOUNT,
    );
    expect(seen.calls()).toBe(1);
    const headers = seen.headers();
    expect(headers['X-Harness-Signature']).toBe(
      `v1=${await hmacHex(SECRET, `${headers['X-Harness-Timestamp']}.${headers['X-Harness-Event-Id']}.${seen.body()}`)}`,
    );
  });
});
