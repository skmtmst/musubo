import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { createDkimTestKey, dkimDnsFetch, signDkim } from '../test-utils/dkim-sign.js';
import type { Env } from '../worker-env.js';
import { receiveRestaurantIntakeEmail } from './restaurant-email-intake.js';
import { parseGmailForwardingRequest } from './restaurant-gmail-forwarding.js';
import { mediaStoreCode, saveMediaStoreCode } from './restaurant-media-store-code.js';
import { listMediaVerifications, startMediaVerification } from './restaurant-media-verification.js';

// Google が送る確認メールと同じ形。リンク・アドレスは架空の値。
const LOCAL = 'r-12345678901234567890123456789012';
const TO = `${LOCAL}@intake.example.test`;
const link = (token: string) => `https://mail-settings.google.com/mail/vf-%5B${token}%5D-AbC_9/x-Yz0123456789`;
const english = (gmail: string, token = 'one') => `${gmail} has requested to automatically forward\nmail to your email\naddress ${TO}.\n\nplease click the link below to confirm the request:\n\n${link(token)}\n\nto cancel this\nverification:\nhttps://mail-settings.google.com/mail/uf-%5Bcancel%5D-0123456789\n`;
const GOOGLE = 'Gmail Team <forwarding-noreply@google.com>';
const IKYU = '=?UTF-8?B?5LiA5LyR?= <from_agent_r@ikyu.com>';
const NOW = '2026-12-24T08:00:00Z';

let f: SqliteD1;
let env: Env['Bindings'];
let keys: Record<string, Awaited<ReturnType<typeof createDkimTestKey>>>;
let raws: Map<string, string>;
let sequence = 0;

async function receive(from: string, domain: string, subject: string, body: string, options: { envelope?: string; signed?: boolean; id?: string } = {}) {
  const id = options.id ?? `<m-${(sequence += 1)}@example.test>`;
  const date = 'Thu, 24 Dec 2026 17:00:00 +0900';
  const headers = [`From: ${from}`, `Date: ${date}`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`, `Message-ID: ${id}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64'];
  const encoded = Buffer.from(body).toString('base64');
  const raw = options.signed === false
    ? [...headers, '', encoded].join('\r\n')
    : await signDkim({ headers, body: encoded, domain, selector: 'sel', key: keys[domain] });
  return receiveRestaurantIntakeEmail({
    from: options.envelope ?? 'shop+caf_=x@gmail.com', to: TO, raw: new Blob([raw]).stream(), rawSize: raw.length,
    headers: new Headers({ from, date, 'message-id': id }), setReject: vi.fn(), forward: vi.fn(), reply: vi.fn(),
  } as unknown as ForwardableEmailMessage, env);
}
const reservation = (store: string, number: string) => [
  `【新規_現地決済】予約受付のお知らせ  [予約NO：${number}] 通知NO：1【店舗ID：${store}】`,
  `●予約番号　　　　：${number}\n●来店日時　　　　：2027年01月05日（火） 11:00\n●来店人数　　　　：2人\n●来店代表者氏名　：試験 太郎（しけん たろう）\n`,
] as const;
const verification = async () => (await listMediaVerifications(env, 's')).get('media-ikyu');
const reasons = () => f.raw.prepare('SELECT quarantine_reason r FROM rt_inbound_emails WHERE quarantine_reason IS NOT NULL ORDER BY rowid').all().map((row) => (row as { r: string }).r);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal('FixedLengthStream', class extends TransformStream<Uint8Array, Uint8Array> { constructor(_length: number) { super(); } });
  keys = { 'google.com': await createDkimTestKey(), 'ikyu.com': await createDkimTestKey() };
  vi.stubGlobal('fetch', dkimDnsFetch(Object.fromEntries(Object.entries(keys).map(([domain, key]) => [`sel._domainkey.${domain}`, key.publicKeyBase64]))));
  f = createTestD1({ now: () => new Date(NOW) });
  f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('o','a','試験');
    INSERT INTO rt_stores(id,organization_id,name,code) VALUES('s','o','試験店舗','S');
    INSERT INTO rt_intake_addresses(id,local_part,store_id) VALUES('ad','${LOCAL}','s');
    INSERT INTO rt_media(id,code,name,sender_addresses,parser_key) VALUES('media-ikyu','ikyu','一休','["from_agent_r@ikyu.com"]','ikyu');`);
  raws = new Map();
  env = {
    DB: f.db, RESTAURANT_INTAKE_DOMAIN: 'intake.example.test', DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true',
    RAW_MAIL: {
      async put(key: string, value: ReadableStream) { raws.set(key, await new Response(value).text()); return { key }; },
      async get(key: string) { const bytes = new TextEncoder().encode(raws.get(key)); return { size: bytes.length, body: new Blob([bytes]).stream() }; },
    },
  } as unknown as Env['Bindings'];
});
afterEach(() => { f.raw.close(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('英語でも日本語でも、確認リンクと申請元だけを読む', () => {
  expect(parseGmailForwardingRequest('(Gmail Forwarding Confirmation - Receive Mail from shop@gmail.com', english('Shop@gmail.com'), TO)).toEqual({ url: link('one'), requester: 'shop@gmail.com' });
  expect(parseGmailForwardingRequest('(Gmail の転送の確認 - shop@example.jp からメールを受け取る', `${TO} への転送を shop@example.jp さんがリクエストしました。\n${link('two')}`, TO)).toEqual({ url: link('two'), requester: 'shop@example.jp' });
  expect(parseGmailForwardingRequest('確認', 'shop@gmail.com https://mail-settings.google.com.evil.example/mail/vf-0123456789', TO)).toBeNull();
  expect(parseGmailForwardingRequest('確認', `shop@gmail.com\nhttps://mail-settings.google.com/mail/uf-0123456789`, TO)).toBeNull();
});

it('確認メールは確認待ちにし、受信の件数と原文の保管に入れない', async () => {
  await receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('shop@gmail.com'));
  expect(await verification()).toMatchObject({ status: 'waiting', method: 'link', url: link('one'), requester: 'shop@gmail.com' });
  expect(f.raw.prepare('SELECT is_verification v, r2_key k, status s FROM rt_inbound_emails').get()).toEqual({ v: 1, k: '', s: 'received' });
  expect(raws.size).toBe(0);
});

it('署名の無い確認メールは出さず、読めなかったものに回す', async () => {
  await receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('attacker@example.test'), { signed: false, envelope: 'forwarding-noreply@google.com' });
  expect(await verification()).toBeUndefined();
  expect(reasons()).toEqual(['gmail_forwarding_unreadable']);
  expect(raws.size).toBe(0);
  expect(f.raw.prepare('SELECT r2_key k, status s FROM rt_inbound_emails').get()).toEqual({ k: '', s: 'quarantined' });
});

it('一休のメールが届くと接続済みになり、後から別の申請が来ても戻らない', async () => {
  await receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('shop@gmail.com'));
  await startMediaVerification(env, 's', (await verification())!.id);
  expect((await verification())?.status).toBe('checking');
  await receive(IKYU, 'ikyu.com', '【一休.comレストラン 送信テスト】試験店舗 様', '送信テストです。');
  expect(await verification()).toMatchObject({ status: 'connected', url: null });
  expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({ n: 0 });

  await receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('next@gmail.com', 'two'));
  expect(await verification()).toMatchObject({ status: 'connected', url: link('two'), requester: 'next@gmail.com' });
  await receive(IKYU, 'ikyu.com', '【一休.comレストラン 送信テスト】試験店舗 様', '送信テストです。');
  expect((await verification())?.url).toBe(link('two'));
  expect(await startMediaVerification(env, 's', (await verification())!.id)).toBe(true);
  expect(await verification()).toMatchObject({ status: 'connected', url: link('two') });
  await receive(IKYU, 'ikyu.com', '【一休.comレストラン 送信テスト】試験店舗 様', '送信テストです。');
  expect(await verification()).toMatchObject({ status: 'connected', url: null });
});

it('配送用の差出人が一休でも、署名が無ければ取り込まない', async () => {
  await receive(IKYU, 'ikyu.com', ...reservation('100001', 'IR1'), { signed: false, envelope: 'from_agent_r@ikyu.com' });
  await receive(IKYU, 'ikyu.com', ...reservation('100001', 'IR1'), { signed: false });
  expect(reasons()).toEqual(['media_signature_failed', 'media_signature_failed']);
  await receive(IKYU, 'ikyu.com', ...reservation('100001', 'IR1'), { envelope: 'from_agent_r@ikyu.com' });
  expect(f.raw.prepare('SELECT external_id e, customer_name c, guest_count g FROM rt_reservations').all()).toEqual([{ e: 'IR1', c: '試験 太郎', g: 2 }]);
});

it('違う店舗番号の予約は取り込まず、読めなかったものに出す', async () => {
  await receive(IKYU, 'ikyu.com', ...reservation('100001', 'IR1'));
  await receive(IKYU, 'ikyu.com', ...reservation('100002', 'IR2'));
  expect(f.raw.prepare('SELECT external_id e FROM rt_reservations').all()).toEqual([{ e: 'IR1' }]);
  expect(reasons()).toEqual(['unprocessed:media_store_mismatch']);
});

it('確認の記録に失敗しても、同じメールの再送で確認待ちになる', async () => {
  const id = '<again@example.test>';
  f.raw.exec(`CREATE TRIGGER fail_once BEFORE INSERT ON rt_media_verifications BEGIN SELECT RAISE(ABORT, 'temporary'); END`);
  await expect(receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('shop@gmail.com'), { id })).rejects.toThrow();
  f.raw.exec('DROP TRIGGER fail_once');
  await receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('shop@gmail.com'), { id });
  const first = await verification();
  expect(first).toMatchObject({ status: 'waiting', requester: 'shop@gmail.com' });
  expect(await receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('shop@gmail.com'), { id })).toMatchObject({ duplicate: true });
  expect((await verification())?.id).toBe(first?.id);
});

it('接続済みで開かずに7日たった申請は、リンクだけを消す', async () => {
  await receive(IKYU, 'ikyu.com', '【一休.comレストラン 送信テスト】試験店舗 様', '送信テストです。');
  await receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('next@gmail.com'));
  vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
  expect(await verification()).toMatchObject({ status: 'connected', url: null });
});

it('店舗番号が無い予約と、知らない種類の予約は確定にしない', async () => {
  const [subject, body] = reservation('100001', 'IR1');
  await receive(IKYU, 'ikyu.com', subject.replace(/【店舗ID.*$/, ''), body);
  await receive(IKYU, 'ikyu.com', subject.replace('新規_現地決済', '新規_リクエスト'), body);
  expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({ n: 0 });
  expect(reasons()).toEqual(['unprocessed:media_store_missing', 'unprocessed:kind_unknown']);
  await receive(IKYU, 'ikyu.com', subject.replace('現地決済', '事前カード決済'), body);
  expect(f.raw.prepare('SELECT external_id e FROM rt_reservations').all()).toEqual([{ e: 'IR1' }]);
});

it('別の店の変更・取消では、確認待ちを接続済みにしない', async () => {
  await receive(IKYU, 'ikyu.com', ...reservation('100001', 'IR1'));
  await receive(GOOGLE, 'google.com', 'Gmail Forwarding Confirmation', english('shop@gmail.com'));
  f.raw.exec(`UPDATE rt_media_verifications SET status = 'waiting'`);
  const [subject, body] = reservation('100002', 'IR9');
  await receive(IKYU, 'ikyu.com', subject.replace('【新規_現地決済】予約受付の', '【変更_現地決済】予約変更受付の'), body);
  await receive(IKYU, 'ikyu.com', subject.replace('【新規_現地決済】予約受付の', '【取消】予約取消完了の'), body);
  expect((await verification())?.status).toBe('waiting');
  expect(reasons()).toEqual(['unprocessed:media_store_mismatch', 'unprocessed:media_store_mismatch']);
});

it('違う店の番号を先に覚えても、番号を直せば自分の店の予約が入る', async () => {
  await receive(IKYU, 'ikyu.com', ...reservation('100002', 'IR9'));
  await receive(IKYU, 'ikyu.com', ...reservation('100001', 'IR1'));
  expect(await mediaStoreCode(env, 's', 'media-ikyu')).toBe('100002');
  await saveMediaStoreCode(env, 's', 'media-ikyu', '100001');
  expect(await mediaStoreCode(env, 's', 'media-ikyu')).toBe('100001');
  await receive(IKYU, 'ikyu.com', ...reservation('100001', 'IR2'));
  await receive(IKYU, 'ikyu.com', ...reservation('100002', 'IR8'));
  expect(f.raw.prepare('SELECT external_id e FROM rt_reservations ORDER BY rowid').all()).toEqual([{ e: 'IR9' }, { e: 'IR2' }]);
  expect(f.raw.prepare('SELECT version v, close_on_booking c FROM rt_store_media_links').get()).toEqual({ v: 0, c: 0 });
});
