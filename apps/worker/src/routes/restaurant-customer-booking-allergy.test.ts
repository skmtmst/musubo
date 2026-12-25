import * as database from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import { defaultRestaurantReservationForm, type RestaurantCustomerBooking } from '@line-crm/shared';
import { saveRestaurantReservationForm } from '../services/restaurant-reservation-form.js';
import { Hono } from 'hono';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const mocks = vi.hoisted(() => ({
  send: vi.fn(async (_env: unknown, _input: unknown) => true),
  realAccountAllergyOptions: null as null | typeof import('../services/allergy-options.js').accountAllergyOptions,
}));
vi.mock('../features/booking/booking-automatic-line.js', () => ({
  sendAutomaticBookingLine: mocks.send,
}));
vi.mock('../services/waitlist-tick.js', () => ({
  processBookingWaitlists: vi.fn(),
}));
vi.mock('../services/allergy-options.js', async (o) => {
  const actual = await o<typeof import('../services/allergy-options.js')>();
  mocks.realAccountAllergyOptions = actual.accountAllergyOptions;
  return { ...actual, accountAllergyOptions: vi.fn(actual.accountAllergyOptions) };
});
vi.mock('@line-crm/db', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  isAccountFeatureEnabled: vi.fn(async () => true),
}));

import * as allergyOptions from '../services/allergy-options.js';
import { restaurantCustomerBooking } from './restaurant-customer-booking.js';
import { resetVerifiedTokensForTest } from './restaurant-customer-identity.js';

let db: SqliteD1;
async function read(r: Response) {
  return (await r.json()) as { data: RestaurantCustomerBooking };
}
const start = '2027-10-01T03:00:00.000Z';
function app() {
  const a = new Hono<Env>();
  a.use('*', async (c, next) => {
    c.env = { DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings'];
    await next();
  });
  a.route('/', restaurantCustomerBooking);
  return a;
}
const request = (path: string, body?: unknown, token = 'one') =>
  app().request(path + (path.includes('?') ? '&' : '?') + 'liffId=liff1', {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const hold = (requestId = 'request_123', token = 'one') =>
  request('/api/liff/restaurant/holds', { storeId: 'store', startsAt: start, guestCount: 2, requestId }, token);

beforeEach(() => {
  vi.clearAllMocks();
  resetVerifiedTokensForTest();
  if (mocks.realAccountAllergyOptions) {
    vi.mocked(allergyOptions.accountAllergyOptions).mockImplementation(mocks.realAccountAllergyOptions);
  }
  db = createTestD1();
  db.raw.exec(`
    INSERT INTO tenants(id,name) VALUES('t1','1'),('t2','2');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id,tenant_id) VALUES('a1','1','1','','','login1','liff1','t1'),('a2','2','2','','','login2','liff2','t2');
    INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('f1','Uone','a1','本人'),('f2','Utwo','a1','二人目');
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a1','店');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','s','a1');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('other','org','他店','o','a2');
    INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table1','store','1','卓1','table',4),('table2','store','2','卓2','table',4);
    INSERT INTO rt_media(id,code,name,sender_addresses,parser_key) VALUES('media','hotpepper','媒体','[]','hp');
    INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store','media',1);
    INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('bs','a1',365,0,0);
  `);
  db.raw
    .prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'staff')")
    .run(JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '12:00', closesAt: '16:00' }] }))));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = new URLSearchParams(String(init?.body));
      return new Response(
        JSON.stringify({ sub: 'U' + b.get('id_token'), aud: b.get('client_id'), exp: Date.now() / 1000 + 3600 }),
        { status: 200 },
      );
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.raw.close();
  vi.unstubAllGlobals();
});

describe('お客さまのアレルギーの選択式（席の予約）', () => {
  const requiredAllergy = async () => {
    const definition = defaultRestaurantReservationForm();
    definition.fields = definition.fields.map(field => field.id === 'allergy' ? { ...field, required: true } : field);
    await saveRestaurantReservationForm(db.db, { storeId: 'store', accountId: 'a1', staffId: 'owner', expectedVersion: 0, definition });
  };
  it('店の情報に、その店のLINEアカウントのアレルギー候補を足す（初期・確認専用・初期なしの3つ）', async () => {
    await database.saveVersionedAccountSetting(db.db, { accountId: 'a1', key: 'friend.allergy_options_v1', data: ['キウイ', '卵'], expectedVersion: 0 });
    db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','allergy-link')");
    for (const query of ['', '?initial=1&guestCount=2', '?initial=1&mine=1&mineOnly=1']) {
      const link = await request(`/api/liff/restaurant/link/allergy-link${query}`);
      expect(link.status).toBe(200);
      expect(((await link.json()) as { data: { allergyOptions?: string[] } }).data.allergyOptions).toEqual(['キウイ', '卵']);
    }
  });
  it('候補を読めなかった時も店の情報は返し、候補は付けない（画面は既定の候補で選べる）', async () => {
    db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','allergy-down')");
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.mocked(allergyOptions.accountAllergyOptions).mockRejectedValueOnce(new Error('D1 down'));
    const link = await request('/api/liff/restaurant/link/allergy-down');
    expect(link.status).toBe(200);
    const { data } = (await link.json()) as { data: { id: string; allergyOptions?: string[] } };
    expect(data.id).toBe('store');
    expect(data).not.toHaveProperty('allergyOptions');
    expect(warn).toHaveBeenCalledWith('restaurant_booking.allergy_options_unavailable');
  });
  it('必須で未回答は、選択式でも何も送らない時も「選んでください」で断り、保存しない', async () => {
    await requiredAllergy();
    const { data: h } = await read(await hold('allergy_required_1'));
    const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
    for (const body of [{}, { allergies: [] }]) {
      const response = await request(url, { expectedVersion: h.version, expectedFormVersion: 1, ...body });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'invalid_reservation_answers', message: 'アレルギーを選んでください' });
    }
    expect(db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ status: 'pending', allergies_json: null });
    const ok = await request(url, { expectedVersion: h.version, expectedFormVersion: 1, allergies: [{ kind: 'option', value: 'なし' }] });
    expect(ok.status).toBe(200);
    expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ allergy_note: 'なし', allergies_json: JSON.stringify([{ kind: 'option', value: 'なし' }]) });
  });
  it('古い画面が文字で送る allergyNote も今までどおり受け、空なら「入れてください」', async () => {
    await requiredAllergy();
    const { data: h } = await read(await hold('allergy_legacy_1'));
    const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
    const empty = await request(url, { expectedVersion: h.version, expectedFormVersion: 1, allergyNote: '' });
    expect(await empty.json()).toMatchObject({ code: 'invalid_reservation_answers', message: 'アレルギーを入れてください' });
    expect((await request(url, { expectedVersion: h.version, expectedFormVersion: 1, allergyNote: '甲殻類全般' })).status).toBe(200);
    expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ allergy_note: '甲殻類全般', allergies_json: null });
  });
  it('選んだ形と文字を両方送ると断る（どちらを信じるか決めない）', async () => {
    const { data: h } = await read(await hold('allergy_both_1'));
    const response = await request(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: h.version, allergies: [{ kind: 'option', value: '卵' }], allergyNote: '卵' });
    expect(response.status).toBe(400);
    expect(db.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ status: 'pending' });
  });
  it('確定済みの答えと違う再送（減った・増えた・すべて未選択）は上書きせず、受付済みと前の内容を返す。種別だけの違いは同じと見る', async () => {
    const { data: h } = await read(await hold('allergy_resend_confirmed'));
    const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
    expect((await request(url, { expectedVersion: h.version, allergies: [{ kind: 'option', value: 'えび' }, { kind: 'option', value: '卵' }] })).status).toBe(200);
    for (const allergies of [[{ kind: 'option', value: '卵' }], [{ kind: 'option', value: 'えび' }, { kind: 'option', value: '卵' }, { kind: 'option', value: '乳' }], []]) {
      const response = await request(url, { expectedVersion: h.version, allergies });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: 'request_conflict', savedAllergies: [{ kind: 'option', value: 'えび' }, { kind: 'option', value: '卵' }] });
    }
    expect((await request(url, { expectedVersion: h.version, allergies: [{ kind: 'other', value: '卵' }, { kind: 'other', value: '海老' }] })).status).toBe(200);
    expect(db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ allergies_json: JSON.stringify([{ kind: 'option', value: 'えび' }, { kind: 'option', value: '卵' }]) });
  });
  it('文字だけの古い記録（えび、卵）で確定済みの予約も、再送の答えと区切って比べる', async () => {
    const { data: h } = await read(await hold('allergy_resend_legacy'));
    const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
    expect((await request(url, { expectedVersion: h.version })).status).toBe(200);
    db.raw.prepare("UPDATE rt_reservations SET allergies_json=NULL, allergy_note='えび、卵' WHERE id=?").run(h.id);
    expect((await request(url, { expectedVersion: h.version, allergies: [{ kind: 'option', value: '卵' }, { kind: 'option', value: 'えび' }] })).status).toBe(200);
    const response = await request(url, { expectedVersion: h.version, allergies: [{ kind: 'option', value: '卵' }] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'request_conflict', savedAllergies: null, savedAllergyNote: 'えび、卵' });
    expect(db.raw.prepare('SELECT allergies_json,allergy_note FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ allergies_json: null, allergy_note: 'えび、卵' });
  });
  it('独立確認：旧画面の「なし」を店の具体的な品目と同じ回答に保存しない', async () => {
    const { data: h } = await read(await hold('indep_legacy_none'));
    db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび', JSON.stringify([{ kind: 'option', value: 'えび' }]), h.id);
    const { customer_version } = db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as { customer_version: number };
    const response = await request(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: customer_version, allergyNote: '無し' });
    const saved = db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id);
    expect([response.status, saved]).toEqual([400, { status: 'pending', allergies_json: JSON.stringify([{ kind: 'option', value: 'えび' }]) }]);
  });
  it('独立確認：すでに記録された品目を「そのほか」の別表記で送っても二重に保存しない', async () => {
    const { data: h } = await read(await hold('indep_merge_duplicate'));
    db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび', JSON.stringify([{ kind: 'option', value: 'えび' }]), h.id);
    const { customer_version } = db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as { customer_version: number };
    const response = await request(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: customer_version, allergies: [{ kind: 'other', value: '海老' }] });
    expect(response.status).toBe(200);
    expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ allergy_note: 'えび', allergies_json: JSON.stringify([{ kind: 'option', value: 'えび' }]) });
  });
  it('独立確認：確定済みの未回答と壊れた選択式データを同じ扱いにしない', async () => {
    const { data: h } = await read(await hold('indep_bad_confirmed'));
    const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
    expect((await request(url, { expectedVersion: h.version, allergies: [] })).status).toBe(200);
    const response = await request(url, { expectedVersion: h.version, allergies: '卵' });
    expect(response.status).toBe(400);
  });
  // 入口（お客さまの仮押さえ・確定・別画面の文字）× 入力の種類 の表。管理画面の4入口と同じ表（restaurant-test-hold-day.test.ts）を使う。
  const ALLERGY_INPUT_TABLE: Array<[string, unknown, { saved: unknown } | { code: string }]> = [
    ['候補', [{ kind: 'option', value: '卵' }], { saved: [{ kind: 'option', value: '卵' }] }],
    ['そのほか', [{ kind: 'other', value: 'キウイ' }], { saved: [{ kind: 'other', value: 'キウイ' }] }],
    ['「なし」だけ', [{ kind: 'option', value: 'なし' }], { saved: [{ kind: 'option', value: 'なし' }] }],
    ['「なし」の言い方（特になし）', [{ kind: 'other', value: '特になし' }], { saved: [{ kind: 'option', value: 'なし' }] }],
    ['「なし」と品目', [{ kind: 'option', value: 'なし' }, { kind: 'option', value: 'えび' }], { code: 'allergy_none_with_others' }],
    ['品目と「無し」と書いた物', [{ kind: 'option', value: 'えび' }, { kind: 'other', value: '無し' }], { code: 'allergy_none_with_others' }],
    ['文の中の「なし」（卵なし）', [{ kind: 'other', value: '卵なし' }], { saved: [{ kind: 'other', value: '卵なし' }] }],
    ['同じ品目の別の書き方（えび・海老）', [{ kind: 'option', value: 'えび' }, { kind: 'other', value: '海老' }], { saved: [{ kind: 'option', value: 'えび' }] }],
    ['似ているだけの物（えび・えびせん）', [{ kind: 'option', value: 'えび' }, { kind: 'other', value: 'えびせん' }], { saved: [{ kind: 'option', value: 'えび' }, { kind: 'other', value: 'えびせん' }] }],
    ['形が違う（文字だけ）', '卵', { code: 'invalid_customer_details' }],
    ['読み取れない文字', [{ kind: 'other', value: '…' }], { code: 'invalid_allergy_text' }],
  ];
  it.each(ALLERGY_INPUT_TABLE)('お客さまの仮押さえで：%s', async (_name, allergies, expected) => {
    const response = await request('/api/liff/restaurant/holds', { storeId: 'store', startsAt: start, guestCount: 2, requestId: 'allergy_table_hold', allergies });
    const body = (await response.json()) as { code?: string; data?: { id: string } };
    if ('code' in expected) {
      expect([response.status, body.code]).toEqual([400, expected.code]);
      expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({ n: 0 });
    } else {
      expect(response.status).toBeLessThan(300);
      expect(JSON.parse((db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(body.data!.id) as { allergies_json: string }).allergies_json)).toEqual(expected.saved);
    }
  });
  it.each(ALLERGY_INPUT_TABLE)('お客さまの確定で：%s', async (_name, allergies, expected) => {
    const { data: h } = await read(await hold('allergy_table_confirm'));
    const response = await request(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: h.version, allergies });
    const body = (await response.json()) as { code?: string };
    const row = db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id) as { status: string; allergies_json: string | null };
    if ('code' in expected) {
      expect([response.status, body.code, row]).toEqual([400, expected.code, { status: 'pending', allergies_json: null }]);
    } else {
      expect([response.status, row.status, JSON.parse(row.allergies_json!)]).toEqual([200, 'confirmed', expected.saved]);
    }
  });
  const NOTE_TABLE: Array<[string, string, { saved: unknown } | { code: string }]> = [
    ['「無し」', '無し', { code: 'allergy_none_with_others' }],
    ['「特になし。」', '特になし。', { code: 'allergy_none_with_others' }],
    ['文の中の「なし」（卵なし）', '卵なし', { saved: [{ kind: 'option', value: 'えび' }, { kind: 'other', value: '卵なし' }] }],
    ['同じ品目の別の書き方（海老）', '海老', { saved: [{ kind: 'option', value: 'えび' }] }],
    ['似ているだけの物（えびせん）', 'えびせん', { saved: [{ kind: 'option', value: 'えび' }, { kind: 'other', value: 'えびせん' }] }],
    ['読み取れない文字', '…', { code: 'invalid_allergy_text' }],
    ['長い文字（150字・今までどおり200字まで）', '甲'.repeat(150), { saved: [{ kind: 'option', value: 'えび' }, { kind: 'other', value: '甲'.repeat(150) }] }],
  ];
  it.each(NOTE_TABLE)('文字の回答を、お店の「えび」の記録に合わせる：%s', async (_name, allergyNote, expected) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const { data: h } = await read(await hold('allergy_table_note'));
    db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび', JSON.stringify([{ kind: 'option', value: 'えび' }]), h.id);
    const { customer_version } = db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as { customer_version: number };
    const response = await request(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: customer_version, allergyNote });
    const body = (await response.json()) as { code?: string };
    const row = db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id) as { status: string; allergies_json: string };
    if ('code' in expected) {
      // お店の入力は残したまま断る。「なし」とぶつかった時は記録に残す（お客さまの情報は書かない）。
      expect([response.status, body.code, row.status, JSON.parse(row.allergies_json)]).toEqual([400, expected.code, 'pending', [{ kind: 'option', value: 'えび' }]]);
      if (expected.code === 'allergy_none_with_others') expect(warn).toHaveBeenCalledWith('restaurant_reservation.allergy_none_conflicts_store_record');
    } else {
      expect([response.status, row.status, JSON.parse(row.allergies_json)]).toEqual([200, 'confirmed', expected.saved]);
    }
    warn.mockRestore();
  });
  it('梨の「ナシ」は「なし」と別の答え：お店の「なし」に足すと、お店の記録も品目も残る', async () => {
    const { data: a } = await read(await hold('allergy_pear_merge'));
    db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('なし', JSON.stringify([{ kind: 'option', value: 'なし' }]), a.id);
    const { customer_version } = db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(a.id) as { customer_version: number };
    const merged = await request(`/api/liff/restaurant/reservations/${a.id}/confirm`, { expectedVersion: customer_version, allergies: [{ kind: 'other', value: 'ﾅｼ' }] });
    expect(merged.status, await merged.clone().text()).toBe(200);
    // お店の「なし」はそのまま残し、品目も残す。見せ方は品目あり（注意が出る）
    expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(a.id)).toEqual({ allergy_note: 'その他：ナシ', allergies_json: JSON.stringify([{ kind: 'option', value: 'なし' }, { kind: 'other', value: 'ナシ' }]) });
  });
  it('梨の「ナシ」と「なし」が同じ送信にあれば順に関係なく断り、確定済みの「なし」へ「ナシ」を再送すると違う答えとして扱う', async () => {
    const { data: b } = await read(await hold('allergy_pear_mixed'));
    for (const allergies of [[{ kind: 'option', value: 'なし' }, { kind: 'other', value: 'ナシ' }], [{ kind: 'other', value: 'ナシ' }, { kind: 'option', value: 'なし' }]]) {
      const response = await request(`/api/liff/restaurant/reservations/${b.id}/confirm`, { expectedVersion: b.version, allergies });
      expect([response.status, ((await response.json()) as { code?: string }).code]).toEqual([400, 'allergy_none_with_others']);
    }
    const url = `/api/liff/restaurant/reservations/${b.id}/confirm`;
    expect((await request(url, { expectedVersion: b.version, allergies: [{ kind: 'option', value: 'なし' }] })).status).toBe(200);
    const resent = await request(url, { expectedVersion: b.version, allergies: [{ kind: 'other', value: 'ナシ' }] });
    expect(resent.status).toBe(409);
    expect(await resent.json()).toMatchObject({ error: 'request_conflict', savedAllergies: [{ kind: 'option', value: 'なし' }] });
  });
  it.each([['ナシ', 'other', 'ナシ', 'kata'], ['ﾅｼ', 'other', 'ナシ', 'half'], ['えび', 'option', 'えび', 'ebi']] as const)('お店の「なし」に「%s」を足して確定した後、応答が切れて同じ送信を再送すると通る（違う答え・「なし」だけは409、混在は400）', async (item, kind, saved, id) => {
    const { data: a } = await read(await hold(`allergy_retry_${id}`));
    db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('なし', JSON.stringify([{ kind: 'option', value: 'なし' }]), a.id);
    const { customer_version } = db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(a.id) as { customer_version: number };
    const url = `/api/liff/restaurant/reservations/${a.id}/confirm`;
    const body = { expectedVersion: customer_version, allergies: [{ kind, value: item }] };
    const first = await request(url, body);
    expect(first.status, await first.clone().text()).toBe(200);
    const stored = () => db.raw.prepare('SELECT status,allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(a.id);
    const after = stored();
    expect(after).toEqual({ status: 'confirmed', allergy_note: kind === 'other' ? `その他：${saved}` : saved, allergies_json: JSON.stringify([{ kind: 'option', value: 'なし' }, { kind, value: saved }]) });
    // 初回と同じ送信の再送（応答切れ）は受付済みとして通し、保存は変えない
    const again = await request(url, body);
    expect(again.status, await again.clone().text()).toBe(200);
    expect(stored()).toEqual(after);
    // 対照：違う品目・品目を足した・「なし」だけは今までどおり 409 で前の内容を返す
    for (const allergies of [[{ kind: 'other', value: '卵' }], [{ kind, value: item }, { kind: 'other', value: '卵' }], [{ kind: 'option', value: 'なし' }]]) {
      const resent = await request(url, { expectedVersion: customer_version, allergies });
      expect([allergies, resent.status]).toEqual([allergies, 409]);
      expect(await resent.json()).toMatchObject({ error: 'request_conflict', savedAllergies: [{ kind: 'option', value: 'なし' }, { kind, value: saved }] });
    }
    // 送った側の「なし」と品目の混在は、確定済みでも 400（保存済みと同じ並びでも通さない）
    const mixed = await request(url, { expectedVersion: customer_version, allergies: [{ kind: 'option', value: 'なし' }, { kind, value: item }] });
    expect([mixed.status, ((await mixed.json()) as { code?: string }).code]).toEqual([400, 'allergy_none_with_others']);
    expect(stored()).toEqual(after);
  });
  it('確定済みの予約でも、形の違う入力は比べる前に 400 で断り、保存しない', async () => {
    const { data: h } = await read(await hold('allergy_shape_confirmed'));
    const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
    expect((await request(url, { expectedVersion: h.version, allergies: [{ kind: 'option', value: '卵' }] })).status).toBe(200);
    for (const allergies of ['卵', [{ kind: 'option' }], [{ kind: 'x', value: '卵' }], {}]) {
      const response = await request(url, { expectedVersion: h.version, allergies });
      expect([response.status, ((await response.json()) as { code?: string }).code]).toEqual([400, 'invalid_customer_details']);
    }
    expect(db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ allergies_json: JSON.stringify([{ kind: 'option', value: '卵' }]) });
  });
  it('「なし」とほかを一緒に送ると、仮押さえ・確定とも理由の code を分けて断る', async () => {
    const both = [{ kind: 'option', value: 'なし' }, { kind: 'option', value: 'えび' }];
    const held = await request('/api/liff/restaurant/holds', { storeId: 'store', startsAt: start, guestCount: 2, requestId: 'allergy_both_hold', allergies: both });
    expect(held.status).toBe(400);
    expect(await held.json()).toMatchObject({ code: 'allergy_none_with_others', message: '「なし」とほかのアレルギーは一緒に選べません' });
    const { data: h } = await read(await hold('allergy_both_confirm'));
    const response = await request(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: h.version, allergies: both });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'allergy_none_with_others' });
    expect(db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({ status: 'pending', allergies_json: null });
  });
  it('お店が品目を記録した予約に、お客さまが「なし」を送ると止める（品目を守る）', async () => {
    const { data: h } = await read(await hold('allergy_store_recorded'));
    db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび', JSON.stringify([{ kind: 'option', value: 'えび' }]), h.id);
    const current = db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as { customer_version: number };
    const response = await request(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: current.customer_version, allergies: [{ kind: 'option', value: 'なし' }] });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'allergy_none_with_others', message: 'お店に「えび」の記録があるため、「なし」は選べません' });
  });
  it('「そのほか」の空・長さは整えた後の文字で数え、候補の変更とは別の code で断る', async () => {
    const { data: h } = await read(await hold('allergy_other_text'));
    const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
    for (const [value, message] of [['その他：', 'そのほかのアレルギーを書いてください'], ['㍿'.repeat(30), 'そのほかのアレルギーは100文字以内で書いてください'], ['😀…', 'そのほかのアレルギーは文字で書いてください']] as const) {
      const response = await request(url, { expectedVersion: h.version, allergies: [{ kind: 'other', value }] });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'invalid_allergy_text', message });
    }
    const option = await request(url, { expectedVersion: h.version, allergies: [{ kind: 'option', value: 'キウイ' }] });
    expect(await option.json()).toMatchObject({ code: 'allergy_option_unavailable' });
  });
  it('候補の設定がずっと読めなくても、全部「そのほか」なら候補を読まずに受け、読めないことを記録に残す', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.mocked(allergyOptions.accountAllergyOptions).mockRejectedValue(new Error('D1 down'));
    try {
      const { data: h } = await read(await hold('allergy_options_down'));
      const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
      const option = await request(url, { expectedVersion: h.version, allergies: [{ kind: 'option', value: '卵' }] });
      expect(option.status).toBe(400);
      expect(await option.json()).toMatchObject({ code: 'allergy_option_unavailable' });
      expect(warn).toHaveBeenCalledWith('restaurant_reservation.allergy_options_unavailable');
      const other = await request(url, { expectedVersion: h.version, allergies: [{ kind: 'other', value: '卵' }, { kind: 'other', value: 'キウイ' }] });
      expect(other.status, await other.clone().text()).toBe(200);
      expect((await read(other)).data.allergies).toEqual([{ kind: 'other', value: '卵' }, { kind: 'other', value: 'キウイ' }]);
    } finally {
      vi.mocked(allergyOptions.accountAllergyOptions).mockReset();
      if (mocks.realAccountAllergyOptions) {
        vi.mocked(allergyOptions.accountAllergyOptions).mockImplementation(mocks.realAccountAllergyOptions);
      }
    }
  });
  it('候補から漏れた品目を候補として送ると allergies を示して断り、「そのほか」で再送すれば受ける', async () => {
    const { data: h } = await read(await hold('allergy_resend_1'));
    const url = `/api/liff/restaurant/reservations/${h.id}/confirm`;
    const rejected = await request(url, { expectedVersion: h.version, allergies: [{ kind: 'option', value: 'キウイ' }] });
    expect(rejected.status).toBe(400);
    expect(((await rejected.json()) as { fields?: Record<string, string> }).fields).toHaveProperty('allergies');
    const ok = await request(url, { expectedVersion: h.version, allergies: [{ kind: 'other', value: 'キウイ' }] });
    expect(ok.status).toBe(200);
    expect((await read(ok)).data.allergies).toEqual([{ kind: 'other', value: 'キウイ' }]);
  });
});
