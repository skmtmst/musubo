import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processStoredRestaurantEmail } from './restaurant-reservation-email.js';
import { detectMediaVerification, listMediaVerifications, markMediaConnected, openAutoVerificationLink, startMediaVerification } from './restaurant-media-verification.js';
import type { Env } from '../worker-env.js';

// 暗証番号・トークンはすべて架空の値。
const RETTY_URL = 'https://owner.retty.me/restaurant/setting/confirm-address/123?token=dummyTokenAbc123';
const TABELOG_URL = 'https://owner.tabelog.com/tn/config/mail_auth?token=dummyToken0123456789';
const HOTPEPPER_URL = 'https://www.cms.hotpepper.jp/CLP/cam030/doMailRegister?SP=DUMMY1&UI=dummyValue123';

let f: SqliteD1;
let currentMail: string;
const NOW = '2026-12-11T08:00:00Z';
const mail = (from: string, subject: string, body: string[]) => [`From: ${from}`, 'Date: Fri, 11 Dec 2026 17:00:00 +0900', `Subject: ${subject}`, 'Content-Type: text/plain; charset=utf-8', '', ...body].join('\r\n');
const media = {
  gurunavi: { id: 'm-g', code: 'gurunavi', name: 'ぐるなび', parser_key: 'gurunavi' },
  retty: { id: 'm-r', code: 'retty', name: 'Retty', parser_key: 'retty' },
  hotpepper: { id: 'm-h', code: 'hotpepper', name: 'ホットペッパーグルメ', parser_key: 'hotpepper' },
  tabelog: { id: 'm-t', code: 'tabelog', name: '食べログ', parser_key: 'tabelog' },
} as const;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('実通信は禁止'); }));
  f = createTestD1({ now: () => new Date(NOW) });
  f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('acc','test-channel','試験','',''),('acc2','test-channel-2','試験2','','');
  INSERT INTO rt_organizations(id,account_id,name) VALUES('org','acc','試験');
  INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('s','org','試験店舗','s','acc'),('other','org','別店舗','o','acc2');
  INSERT INTO rt_media(id,code,name,sender_addresses,parser_key) VALUES('m-g','gurunavi','ぐるなび','[]','gurunavi'),('m-r','retty','Retty','[]','retty'),('m-h','hotpepper','ホットペッパーグルメ','[]','hotpepper'),('m-t','tabelog','食べログ','[]','tabelog');`);
});
afterEach(() => { f.raw.close(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function env(fetcher?: typeof fetch) {
  if (fetcher) vi.stubGlobal('fetch', fetcher);
  return { DB: f.db, RAW_MAIL: { async get() { const bytes = new TextEncoder().encode(currentMail); return { size: bytes.length, body: new Blob([bytes]).stream() }; } } } as unknown as Env['Bindings'];
}
async function ingest(code: keyof typeof media, id = `in-${code}`, fetcher?: typeof fetch) {
  f.raw.prepare("INSERT OR IGNORE INTO rt_inbound_emails(id,message_id,store_id,media_id,r2_key,status) VALUES(?, ?, 's', ?, 'dummy', 'received')").run(id, `<${id}@test>`, media[code].id);
  await processStoredRestaurantEmail({ env: env(fetcher), storeId: 's', inboundEmailId: id, eventId: `ev-${id}`, objectKey: 'dummy', media: media[code], fallbackSubject: '', fallbackDate: null });
}
const row = (mediaId: string) => f.raw.prepare("SELECT method,status,pin,url FROM rt_media_verifications WHERE store_id='s' AND media_id=?").get(mediaId) as Record<string, unknown> | undefined;

it('4媒体の確認メールを見分け、番号とリンクだけを取り出す', () => {
  expect(detectMediaVerification('gurunavi', '［ぐるなび］［仮登録］メールアドレスを認証してください', '■暗証番号：１２３４\n')).toMatchObject({ method: 'pin', pin: '1234' });
  expect(detectMediaVerification('retty', '通知先設定の確認', `下記を開いてください\n${RETTY_URL}\n`)).toMatchObject({ method: 'link', url: RETTY_URL, validHours: 12 });
  expect(detectMediaVerification('tabelog', 'メールアドレス登録のご確認【食べログ予約サービス】', `${TABELOG_URL}\n`)).toMatchObject({ method: 'link', url: TABELOG_URL, validHours: 24 });
  expect(detectMediaVerification('hotpepper', '〔ホットペッパー グルメ/レストランボード〕機能メール〔仮〕登録', `${HOTPEPPER_URL}\n`)).toMatchObject({ method: 'auto_link', url: HOTPEPPER_URL });
  // 媒体と件名が合わない・リンク先が違うものは確認メールとみなさない。
  expect(detectMediaVerification('retty', '通知先設定の確認', 'https://evil.example/confirm-address/1?token=dummyTokenAbc123')).toBeNull();
  expect(detectMediaVerification('tabelog', '【新規予約】新しい予約が入りました。', TABELOG_URL)).toBeNull();
});

it('確認メールは予約として数えず、1通目の予約メールで接続済みになる', async () => {
  currentMail = mail('reserve@retty.me', '通知先設定の確認', [RETTY_URL]);
  await ingest('retty', 'in-verify');
  expect(row('m-r')).toMatchObject({ method: 'link', status: 'waiting', url: RETTY_URL });
  expect(f.raw.prepare("SELECT is_verification FROM rt_inbound_emails WHERE id='in-verify'").get()).toEqual({ is_verification: 1 });
  expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({ n: 0 });

  const id = (f.raw.prepare("SELECT id FROM rt_media_verifications WHERE media_id='m-r'").get() as { id: string }).id;
  expect(await startMediaVerification(env(), 's', id)).toBe(true);
  expect(await startMediaVerification(env(), 'other', id)).toBe(false);
  expect(row('m-r')).toMatchObject({ status: 'checking' });

  currentMail = mail('reserve@retty.me', '【返信不可】Retty新規予約 01/15 19:00 ~ 2名', ['予約番号：R-TEST-1']);
  await ingest('retty', 'in-reserve');
  expect(row('m-r')).toMatchObject({ status: 'connected', pin: null, url: null });
});

it('ホットペッパーは完了の画面が出たときだけ接続済みにする', async () => {
  currentMail = mail('jp_kanri@hotpepper.jp', '〔ホットペッパー グルメ/レストランボード〕機能メール〔仮〕登録', [HOTPEPPER_URL]);
  const ok = vi.fn(async () => new Response('<p>機能メール登録が完了しました</p>', { status: 200 }));
  await ingest('hotpepper', 'in-hp', ok as unknown as typeof fetch);
  expect(ok).toHaveBeenCalledTimes(1);
  expect(String((ok.mock.calls[0] as unknown[])[0])).toBe(HOTPEPPER_URL);
  expect(row('m-h')).toMatchObject({ method: 'auto_link', status: 'connected', url: null });

  const expired = vi.fn(async () => new Response('<p>URLの有効期限が切れています</p>', { status: 200 }));
  expect(await openAutoVerificationLink(env(), 's', 'm-h', HOTPEPPER_URL, expired as unknown as typeof fetch)).toBe('auto_failed');
});

it('自動で開けなかったホットペッパーは手で開けるようにリンクを残す', async () => {
  currentMail = mail('jp_kanri@hotpepper.jp', '〔ホットペッパー グルメ/レストランボード〕機能メール〔仮〕登録', [HOTPEPPER_URL]);
  await ingest('hotpepper', 'in-hp', vi.fn(async () => { throw new Error('network'); }) as unknown as typeof fetch);
  expect(row('m-h')).toMatchObject({ status: 'auto_failed', url: HOTPEPPER_URL });
});

it('期限を過ぎた確認は期限切れにして番号とリンクを消す', async () => {
  currentMail = mail('reserve@retty.me', '通知先設定の確認', [RETTY_URL]);
  await ingest('retty');
  vi.setSystemTime(new Date('2026-12-12T09:00:00Z'));
  const list = await listMediaVerifications(env(), 's');
  expect(list.get('m-r')).toMatchObject({ status: 'expired', url: null });
});

it('接続済みは別の店や媒体に広がらない', async () => {
  currentMail = mail('reserve@retty.me', '通知先設定の確認', [RETTY_URL]);
  await ingest('retty');
  await markMediaConnected(env(), 'other', 'm-r');
  await markMediaConnected(env(), 's', 'm-g');
  expect(row('m-r')).toMatchObject({ status: 'waiting' });
});

it('つながった日時と開いた日時は、世界標準時の印を付けて返す', async () => {
  currentMail = mail('reserve@retty.me', '通知先設定の確認', [RETTY_URL]);
  await ingest('retty', 'in-verify-time');
  const { id } = (await listMediaVerifications(env(), 's')).get('m-r')!;
  expect(await startMediaVerification(env(), 's', id)).toBe(true);
  await markMediaConnected(env(), 's', 'm-r');
  const view = (await listMediaVerifications(env(), 's')).get('m-r')!;
  for (const value of [view.startedAt, view.connectedAt]) {
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    // 9時間ずれていないこと。
    expect(Math.abs(Date.parse(value!) - Date.now())).toBeLessThan(60_000);
  }
});
