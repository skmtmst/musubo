import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { startImpersonation } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { ADMIN_SESSION_BEARER_PREFIX, authMiddleware } from '../middleware/auth.js';
import { isStaffExplicitAllow } from '../middleware/auth/permissions/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { isForbiddenWhileImpersonating, piiMaskMiddleware } from '../middleware/impersonation.js';
import { sensitiveOperationMiddleware } from '../middleware/sensitive-step-up.js';
import { createStyleScheduleFixture } from '../test-utils/style-schedule-fixture.js';
import { accountSettings } from './account-settings.js';
import { featureSettings } from './feature-settings.js';
import { restaurantDelivery } from './restaurant-delivery.js';
import { restaurantExternalLinks } from './restaurant-external-links.js';
import { restaurantGoogle } from './restaurant-google.js';
import { restaurantGooglePosts } from './restaurant-google-posts.js';
import { restaurantGoogleProfile } from './restaurant-google-profile.js';
import { restaurantTest } from './restaurant-test.js';
import { styles } from './styles.js';
import { visitStamps } from './visit-stamps.js';

let fixture: ReturnType<typeof createStyleScheduleFixture>;
let app: Hono<Env>;

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

beforeEach(() => {
  fixture = createStyleScheduleFixture();
  // 実サービスへ通信せず、店舗の接続状態も合成データだけで調べる。
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  fixture.raw.prepare('UPDATE tenants SET feature_packs=? WHERE id=?')
    .run('["restaurant"]', DEFAULT_TENANT_ID);
  fixture.raw.prepare('UPDATE rt_organizations SET tenant_id=?').run(DEFAULT_TENANT_ID);
  fixture.raw.prepare(`INSERT INTO staff_members
    (id,name,role,api_key,tenant_id,account_scope,permission_keys,view_permission_keys)
    VALUES('permissions-staff','試験担当','staff','permissions-test-key',?,'all','[]','[]')`)
    .run(DEFAULT_TENANT_ID);
  app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.use('*', tenantScopeMiddleware);
  app.use('/api/*', piiMaskMiddleware);
  app.use('/api/*', featureEnforcementMiddleware);
  app.use('/api/*', sensitiveOperationMiddleware);
  app.route('/', accountSettings);
  app.route('/', featureSettings);
  app.route('/', styles);
  app.route('/', visitStamps);
  app.route('/', restaurantExternalLinks);
  app.route('/', restaurantTest);
  app.route('/', restaurantGoogle);
  app.route('/', restaurantGoogleProfile);
  app.route('/', restaurantGooglePosts);
  app.route('/', restaurantDelivery);
});

afterEach(() => { fixture.raw.close(); vi.unstubAllGlobals(); });

function baseEnv(): Env['Bindings'] {
  return {
    DB: fixture.db,
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    GOOGLE_BUSINESS_ENABLED: 'true',
    GOOGLE_BUSINESS_WRITE_ENABLED: 'true',
    LINE_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    DEMAECAN_API_BASE_URL: 'https://delivery.example.test',
    DEMAECAN_API_TOKEN: 'demaecan-test-token',
  } as unknown as Env['Bindings'];
}

function request(path: string, method = 'GET', body?: unknown, token = 'permissions-test-key') {
  const fullPath = path.startsWith('/api/') ? path : `/api/restaurant-test/${path}`;
  return app.request(fullPath, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, baseEnv());
}

async function createSessionToken(staffId = 'permissions-staff', rawToken = `session-${staffId}`): Promise<string> {
  const hash = await sha256Hex(rawToken);
  fixture.raw.prepare(`INSERT OR REPLACE INTO admin_sessions (token_hash, staff_id, expires_at)
    VALUES (?, ?, '2099-01-01T00:00:00Z')`).run(hash, staffId);
  return `${ADMIN_SESSION_BEARER_PREFIX}${rawToken}`;
}

function grant(edit: string[] = [], view: string[] = []) {
  fixture.raw.prepare('UPDATE staff_members SET permission_keys=?,view_permission_keys=? WHERE id=?')
    .run(JSON.stringify(edit), JSON.stringify(view), 'permissions-staff');
}

describe('飲食予約の操作権限', () => {
  const operations = [
    ['POST', 'reservations/manual', { storeId: 'store' }],
    ['POST', 'reservations/walk-in', { storeId: 'store' }],
    ['POST', 'reservations/holds', { storeId: 'store' }],
    ['PATCH', 'reservations/r', { status: 'cancelled', expectedVersion: 1 }],
    ['PATCH', 'reservations/r', { guestCount: 3, expectedVersion: 1 }],
    ['PATCH', 'reservations/r', { tableId: 't1', expectedVersion: 1 }],
    ['POST', 'reservations/r/attendance', { action: 'visited', expectedVersion: 1, requestId: 'permissions-visit' }],
    ['POST', 'reservations/r/attendance', { action: 'depart', expectedVersion: 1, requestId: 'permissions-depart' }],
    ['POST', 'reservations/r/visit', { kind: 'visited', expectedVersion: 1, requestId: 'permissions-legacy' }],
    ['DELETE', 'reservations/r/visit', undefined],
  ] as const;

  it.each(operations)('キーなしでは %s %s を業務処理前に拒否する', async (method, path, body) => {
    const response = await request(`${path}?account_id=a`, method, body);
    expect(response.status).toBe(403);
    expect(fixture.raw.prepare("SELECT status,guest_count FROM rt_reservations WHERE id='r'").get())
      .toEqual({ status: 'confirmed', guest_count: 2 });
  });

  it('予約のviewだけでは取消を許さない', async () => {
    grant([], ['/restaurant-test/reservations']);
    expect((await request('reservations/r?account_id=a', 'PATCH', { status: 'cancelled', expectedVersion: 1 })).status).toBe(403);
  });

  it('予約のeditがあれば担当店の予約を取り消せる', async () => {
    grant(['/restaurant-test/reservations']);
    expect((await request('reservations/r?account_id=a', 'PATCH', { status: 'cancelled', expectedVersion: 1 })).status).toBe(200);
  });
});

describe('閲覧者へ返す飲食予約の個人情報', () => {
  it('電話は一部だけにし、内部メモは返さない', async () => {
    grant([], ['/restaurant-test/reservations']);
    fixture.raw.prepare("UPDATE staff_members SET access_level='read_only' WHERE id='permissions-staff'").run();
    fixture.raw.prepare("UPDATE rt_reservations SET customer_phone=?,note=? WHERE id='r'")
      .run('08000000000', '試験用の内部メモ');
    const response = await request('snapshot?account_id=a');
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { reservations: Array<Record<string, unknown>> } };
    expect(body.data.reservations[0]).toMatchObject({ customer_phone: '080-****-0000', note: null });
    expect(JSON.stringify(body)).not.toContain('試験用の内部メモ');
    expect(JSON.stringify(body)).not.toContain('08000000000');
  });
});

describe('担当する店舗の境界', () => {
  beforeEach(() => {
    grant(['/restaurant-test/reservations']);
    fixture.raw.prepare("UPDATE staff_members SET account_scope='accounts' WHERE id='permissions-staff'").run();
    fixture.raw.exec(`INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at)
      VALUES('permissions-staff','a',datetime('now'));
      INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
      VALUES('foreign-r','foreign-store','phone','試験',2,'2026-11-01T01:00:00Z','2026-11-01T02:00:00Z','confirmed');`);
  });

  it('tenant_idを併記してもsnapshotに担当外の店舗を返さない', async () => {
    const response = await request(`snapshot?account_id=a&tenant_id=${DEFAULT_TENANT_ID}`);
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { stores: Array<{ id: string }> } };
    expect(body.data.stores.map(store => store.id)).toEqual(['store']);
  });

  it('tenant_idを併記しても担当外店舗の来店を記録できない', async () => {
    const response = await request(`reservations/foreign-r/attendance?account_id=a&tenant_id=${DEFAULT_TENANT_ID}`,
      'POST', { action: 'visited', expectedVersion: 1, requestId: 'permissions-foreign' });
    expect(response.status).toBe(403);
    expect(fixture.raw.prepare("SELECT status FROM rt_reservations WHERE id='foreign-r'").get())
      .toEqual({ status: 'confirmed' });
  });
});

describe('飲食予約の空き待ち・外部予約リンクの操作権限', () => {
  beforeEach(() => {
    fixture.raw.exec(`
      INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,customer_phone,identity_key,status)
      VALUES('wait-1','store','2099-11-01T01:00:00Z',2,'待ち客','09011112222','phone:09011112222','waiting');
      INSERT INTO rt_reservation_external_links(id,store_id,provider,external_id,reservation_id,version,updated_by)
      VALUES('ext-link-1','store','restaurant_board','rb-1','r',1,'seed');
    `);
  });

  const extraWriteOps = [
    ['POST', 'seat-waitlist?account_id=a', { storeId: 'store', startsAt: '2099-11-01T03:00:00Z', guestCount: 2, customerName: '新規待ち', lineUid: 'Uf' }],
    ['DELETE', 'seat-waitlist/wait-1?account_id=a', undefined],
    ['POST', 'seat-waitlist/wait-1/convert?account_id=a', { tableId: 't1' }],
    ['POST', 'external-links?account_id=a&storeId=store', { provider: 'restaurant_board', externalId: 'rb-new', reservationId: 'r' }],
    ['PATCH', 'external-links/ext-link-1?account_id=a&storeId=store', { expectedVersion: 1, reservationId: 'r' }],
    ['DELETE', 'external-links/ext-link-1?account_id=a&storeId=store', { expectedVersion: 1 }],
  ] as const;

  it.each(extraWriteOps)('キーなしおよびviewのみでは %s %s を403で拒否する', async (method, path, body) => {
    expect((await request(path, method, body)).status).toBe(403);
    grant([], ['/restaurant-test/reservations']);
    expect((await request(path, method, body)).status).toBe(403);
  });

  it('予約のeditがあれば外部予約リンク登録と空き待ち取消を行える', async () => {
    grant(['/restaurant-test/reservations']);
    expect((await request('external-links?account_id=a&storeId=store', 'POST', {
      provider: 'restaurant_board', externalId: 'rb-allowed', reservationId: 'r',
    })).status).toBe(201);
    expect((await request('seat-waitlist/wait-1?account_id=a', 'DELETE')).status).toBe(200);
  });
});

describe('閲覧者および予約閲覧のみの担当者へ返す個人情報の保護', () => {
  beforeEach(() => {
    fixture.raw.exec(`
      UPDATE rt_reservations
         SET customer_phone='09012345678',
             note='常連・窓側希望の内部メモ',
             allergy_note='甲殻類アレルギー'
       WHERE id='r';
      INSERT INTO rt_reservation_departures(id,reservation_id,store_id,request_id,occurred_at,checkout_amount)
      VALUES('dep-1','r','store','req-dep-1','2026-11-01T02:00:00Z',9800);
      INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,guest_count,starts_at,ends_at,status,note)
      VALUES('r-walk','store','manual','飛込 太郎','08022223333',2,'2026-11-01T03:00:00Z','2026-11-01T04:00:00Z','seated','ウォークイン（予約なしの来店） 現金払い要注意メモ');
      INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,guest_count,starts_at,ends_at,status,note)
      VALUES('r-future-pii','store','phone','未来予約 太郎','09088887777',2,'2099-11-01T03:00:00Z','2099-11-01T05:00:00Z','confirmed','未来予約の内部メモ');
      INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,email,google_email,line_uid,role,status)
      VALUES('mem-1','org','store','店員A','secret-staff@example.com','secret-g@example.com','U-secret-staff','staff','active');
      INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,customer_phone,identity_key,status)
      VALUES('wait-pii','store','2099-11-01T01:30:00Z',2,'待ち花子','07044445555','phone:07044445555','waiting');
    `);
  });

  it.each([
    { label: 'access_level=read_onlyの管理者', role: 'admin', accessLevel: 'read_only', edit: [] as string[], view: [] as string[] },
    { label: '予約viewのみのstaff', role: 'staff', accessLevel: 'full', edit: [] as string[], view: ['/restaurant-test/reservations', '/'] },
  ])('$label には全予約読取口で電話を伏せ内部メモ・会計額・名簿連絡先を返さず、ウォークイン印とアレルギーは保つ', async ({ role, accessLevel, edit, view }) => {
    grant(edit, view);
    fixture.raw.prepare('UPDATE staff_members SET role=?, access_level=? WHERE id=?')
      .run(role, accessLevel, 'permissions-staff');

    const snapRes = await request('snapshot?account_id=a');
    expect(snapRes.status).toBe(200);
    const snapText = await snapRes.text();
    expect(snapText).not.toContain('09012345678');
    expect(snapText).not.toContain('08022223333');
    expect(snapText).not.toContain('常連・窓側希望の内部メモ');
    expect(snapText).not.toContain('現金払い要注意メモ');
    expect(snapText).not.toContain('secret-staff@example.com');
    expect(snapText).not.toContain('secret-g@example.com');
    expect(snapText).not.toContain('U-secret-staff');
    const snap = JSON.parse(snapText) as {
      data: {
        reservations: Array<Record<string, unknown>>;
        items: Array<Record<string, unknown>>;
      };
    };
    const rSnap = snap.data.reservations.find((row) => row.id === 'r')!;
    expect(rSnap).toMatchObject({
      customer_phone: '090-****-5678',
      note: null,
      checkout_amount: null,
      allergy_note: '甲殻類アレルギー',
    });
    const walkSnap = snap.data.reservations.find((row) => row.id === 'r-walk')!;
    expect(walkSnap).toMatchObject({
      customer_phone: '080-****-3333',
      note: 'ウォークイン',
    });

    const dayRes = await request('reservations/day?account_id=a&storeId=store&date=2026-11-01');
    expect(dayRes.status).toBe(200);
    const dayText = await dayRes.text();
    expect(dayText).not.toContain('09012345678');
    expect(dayText).not.toContain('常連・窓側希望の内部メモ');
    expect(dayText).toContain('090-****-5678');

    const singleRes = await request('reservations/r?account_id=a');
    expect(singleRes.status).toBe(200);
    const singleBody = await singleRes.json() as { data: { reservation: Record<string, unknown> } };
    expect(singleBody.data.reservation).toMatchObject({ note: null });

    const singlePhoneRes = await request('reservations/r-walk?account_id=a');
    expect(singlePhoneRes.status).toBe(200);
    const singlePhoneBody = await singlePhoneRes.json() as { data: { reservation: Record<string, unknown> } };
    expect(singlePhoneBody.data.reservation).toMatchObject({ contactLabel: '080-****-3333', note: 'ウォークイン' });

    const boardRes = await request('board?account_id=a&storeId=store&from=2026-11-01&to=2026-11-02');
    expect(boardRes.status).toBe(200);
    const boardText = await boardRes.text();
    expect(boardText).not.toContain('常連・窓側希望の内部メモ');
    expect(boardText).not.toContain('現金払い要注意メモ');

    const previewRes = await request('closures/preview?account_id=a', 'POST', {
      storeId: 'store', startDate: '2099-11-01', endDate: '2099-11-01', allDay: true, kind: 'temporary_closed',
    });
    if (previewRes.status === 200) {
      const previewText = await previewRes.text();
      expect(previewText).not.toContain('09088887777');
      expect(previewText).toContain('090-****-7777');
    } else {
      expect(previewRes.status).toBe(403);
    }

    const waitRes = await request('seat-waitlist?account_id=a&storeId=store&date=2099-11-01');
    expect(waitRes.status).toBe(200);
    const waitText = await waitRes.text();
    expect(waitText).not.toContain('07044445555');
    expect(waitText).toContain('070-****-5555');

    const searchRes = await request(`customers/search?account_id=a&storeId=store&q=${encodeURIComponent('花子')}`);
    expect(searchRes.status).toBe(200);
    const searchText = await searchRes.text();
    expect(searchText).not.toContain('09012345678');

    const reversePhoneRes = await request('customers/search?account_id=a&storeId=store&q=12345678');
    expect(reversePhoneRes.status).toBe(200);
    const reverseBody = await reversePhoneRes.json() as { data: unknown[] };
    expect(reverseBody.data).toEqual([]);

    const styleRes = await request('/api/dashboard/style/bookings?account_id=a&style=restaurant&from=2026-11-01&to=2026-11-02');
    expect(styleRes.status).toBe(200);
    const styleText = await styleRes.text();
    expect(styleText).not.toContain('09012345678');
    expect(styleText).not.toContain('08022223333');
  });

  it('マスク電話単独では必ず未取得を返し、閲覧制限対象の生電話推測を防ぎつつreservationId照会だけで来店回数を返す', async () => {
    grant([], ['/restaurant-test/reservations']);
    fixture.raw.exec(`
      UPDATE staff_members SET access_level='read_only', account_scope='accounts' WHERE id='permissions-staff';
      INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('permissions-staff','a',datetime('now'));
      UPDATE rt_reservations SET source='phone', line_uid=NULL, status='visited', customer_phone='０９０－１２３４－５６７８' WHERE id='r';
    `);

    const expectedUnavailable = {
      success: true,
      data: { visitCount: null, visits: [], unavailable: true },
    };

    // 1. 店舗内に番号が1件だけでも、マスク済み電話番号単独で来た時は逆引きせず必ず未取得（visitCount:null, unavailable:true）を返す（偽の0回にもしない）
    for (const maskedInput of [
      '090-****-5678',
      '090-***4-5678',
      '090-1***-5678',
      '090-**34-5678',
      '090-*****-5678',
      '090-****-567_',
      '090-%-5678',
      '090-____-5678',
      '090****5678',
      '080-****-0000',
      '****',
    ]) {
      const res = await request(`customers/history?account_id=a&storeId=store&phone=${encodeURIComponent(maskedInput)}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain('09012345678');
      expect(text).not.toContain('０９０');
      expect(text).not.toContain('常連・窓側希望の内部メモ');
      expect(JSON.parse(text)).toEqual(expectedUnavailable);
    }

    // 2. R2対策：閲覧制限対象（read_only / 予約viewのみ）が生電話番号の候補を送っても未取得を返し、中間4桁の正誤を区別させない
    const probeHitCandidate = await (await request('customers/history?account_id=a&storeId=store&phone=09012345678')).json();
    const probeMissCandidate = await (await request('customers/history?account_id=a&storeId=store&phone=09099995678')).json();
    expect(probeHitCandidate).toEqual(expectedUnavailable);
    expect(probeMissCandidate).toEqual(expectedUnavailable);
    expect(probeHitCandidate).toEqual(probeMissCandidate);

    fixture.raw.exec("UPDATE staff_members SET role='staff', access_level='full' WHERE id='permissions-staff'");
    const viewOnlyStaffProbe = await (await request('customers/history?account_id=a&storeId=store&phone=09012345678')).json();
    expect(viewOnlyStaffProbe).toEqual(expectedUnavailable);
    fixture.raw.exec("UPDATE staff_members SET role='admin', access_level='read_only' WHERE id='permissions-staff'");

    // 3. R3対策：不正な旧電話データが混在し同一マスクの複数番号がある場合も、マスク照会は常に未取得になる
    fixture.raw.exec(`
      INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,guest_count,starts_at,ends_at,status)
      VALUES
        ('bad-legacy-phone','store','phone','旧不正データ','090abcd5678',2,'2026-11-02T01:00:00Z','2026-11-02T02:00:00Z','visited'),
        ('r-same-mask','store','phone','別客','09099995678',2,'2026-11-02T03:00:00Z','2026-11-02T04:00:00Z','confirmed');
    `);
    const maskedWithLegacy = await request('customers/history?account_id=a&storeId=store&phone=090-****-5678');
    expect(maskedWithLegacy.status).toBe(200);
    expect(await maskedWithLegacy.json()).toEqual(expectedUnavailable);

    // 4. 担当店舗を確認した reservationId 指定なら、対象予約本人の正確な来店回数（1回 / 初回0回 / 旧不正電話は未取得）を生番号非露出で返し、偽装クエリで上書きされない
    const byResVisited = await request('customers/history?account_id=a&storeId=store&reservationId=r&phone=08099990000&lineUid=forged');
    expect(byResVisited.status).toBe(200);
    const byResVisitedText = await byResVisited.text();
    expect(byResVisitedText).not.toContain('09012345678');
    expect(byResVisitedText).not.toContain('customer_phone');
    expect(byResVisitedText).not.toContain('常連・窓側希望の内部メモ');
    expect(JSON.parse(byResVisitedText)).toMatchObject({
      success: true,
      data: { visitCount: 1, visits: [expect.objectContaining({ id: 'r' })] },
    });

    const byResExcluded = await request('customers/history?account_id=a&storeId=store&reservationId=r&excludeReservationId=r&phone=08099990000&lineUid=forged');
    expect(byResExcluded.status).toBe(200);
    expect(await byResExcluded.json()).toEqual({ success: true, data: { visitCount: 0, visits: [] } });

    const byResFirstTimer = await request('customers/history?account_id=a&storeId=store&reservationId=r-same-mask');
    expect(byResFirstTimer.status).toBe(200);
    expect(await byResFirstTimer.json()).toEqual({
      success: true,
      data: { visitCount: 0, visits: [] },
    });

    const byResBadPhone = await request('customers/history?account_id=a&storeId=store&reservationId=bad-legacy-phone');
    expect(byResBadPhone.status).toBe(200);
    expect(await byResBadPhone.json()).toEqual(expectedUnavailable);

    // 5. 他店舗の予約IDを自店舗指定に混ぜても404で拒否し、担当外店舗への照会も拒否する
    fixture.raw.exec(`
      INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,guest_count,starts_at,ends_at,status)
      VALUES('r-other-store','foreign-store','phone','他店客','09055556666',2,'2026-11-02T03:00:00Z','2026-11-02T04:00:00Z','visited');
    `);
    expect((await request('customers/history?account_id=a&storeId=store&reservationId=r-other-store')).status).toBe(404);
    expect((await request(`customers/history?account_id=a&tenant_id=${DEFAULT_TENANT_ID}&storeId=foreign-store&reservationId=r-other-store`)).status).toBe(400);
    expect((await request(`customers/history?tenant_id=${DEFAULT_TENANT_ID}&storeId=foreign-store&reservationId=r-other-store`)).status).toBe(400);

    // 6. 予約編集権限を持つ通常担当者（full）は正規電話番号による履歴検索を維持し、不正文字列は400、マスク文字列は未取得にする
    grant(['/restaurant-test/reservations']);
    fixture.raw.exec("UPDATE staff_members SET access_level='full' WHERE id='permissions-staff'");
    const editorValid = await request(`customers/history?account_id=a&storeId=store&phone=${encodeURIComponent('０９０－１２３４－５６７８')}`);
    expect(editorValid.status).toBe(200);
    expect(await editorValid.json()).toMatchObject({
      success: true,
      data: { visitCount: 1, visits: [expect.objectContaining({ id: 'r' })] },
    });
    for (const invalidEditorPhone of ['090-%-5678', '090-____-5678', '090abcd5678']) {
      expect((await request(`customers/history?account_id=a&storeId=store&phone=${encodeURIComponent(invalidEditorPhone)}`)).status).toBe(400);
    }
    const editorMasked = await request('customers/history?account_id=a&storeId=store&phone=090-****-5678');
    expect(editorMasked.status).toBe(200);
    expect(await editorMasked.json()).toEqual(expectedUnavailable);
  });

  it('予約editを持つ担当者には電話番号全文と内部メモ・会計額を返す', async () => {
    grant(['/restaurant-test/reservations']);
    const snapRes = await request('snapshot?account_id=a');
    expect(snapRes.status).toBe(200);
    const snap = await snapRes.json() as { data: { reservations: Array<Record<string, unknown>> } };
    const rSnap = snap.data.reservations.find((row) => row.id === 'r')!;
    expect(rSnap).toMatchObject({
      customer_phone: '09012345678',
      note: '常連・窓側希望の内部メモ',
      checkout_amount: 9800,
    });
  });
});

describe('アカウント未指定で統括のみ指定した場合の担当店舗境界', () => {
  beforeEach(() => {
    fixture.raw.exec(`
      INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at)
      VALUES('permissions-staff','a',datetime('now'));
      INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
      VALUES('foreign-r','foreign-store','phone','他店客',2,'2026-11-01T01:00:00Z','2026-11-01T02:00:00Z','confirmed');
      INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,ota_capacity,line_capacity,walk_in_capacity,same_day_capacity)
      VALUES('foreign-slot','foreign-store','2026-11-01T09:00:00Z',10,2,4,2,2);
      INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,identity_key,status)
      VALUES('foreign-wait','foreign-store','2099-11-01T01:00:00Z',2,'他店待ち','name:他店待ち','waiting');
    `);
  });

  it.each(['staff', 'admin'] as const)('店舗限定の %s が ?tenant_id のみで呼んでも担当店以外の読取・更新ができない', async (role) => {
    grant(['/restaurant-test/reservations']);
    fixture.raw.prepare("UPDATE staff_members SET role=?, account_scope='accounts' WHERE id='permissions-staff'").run(role);

    const storesRes = await request(`stores?tenant_id=${DEFAULT_TENANT_ID}`);
    expect(storesRes.status).toBe(200);
    const storesBody = await storesRes.json() as { data: { stores: Array<{ id: string }> } };
    expect(storesBody.data.stores.map((s) => s.id)).toEqual(['store']);

    const snapRes = await request(`snapshot?tenant_id=${DEFAULT_TENANT_ID}`);
    expect(snapRes.status).toBe(200);
    const snapBody = await snapRes.json() as {
      data: {
        stores: Array<{ id: string }>;
        reservations: Array<{ id: string }>;
        menuItems: Array<{ id: string }>;
      };
    };
    expect(snapBody.data.stores.map((s) => s.id)).toEqual(['store']);
    expect(snapBody.data.reservations.map((r) => r.id)).toEqual(['r']);
    expect(snapBody.data.menuItems.map((m) => m.id)).toEqual(['course']);

    fixture.raw.prepare("UPDATE staff_members SET view_permission_keys=? WHERE id='permissions-staff'").run('["/restaurant-test/menu"]');
    const menusRes = await request(`menus?tenant_id=${DEFAULT_TENANT_ID}`);
    expect(menusRes.status).toBe(200);
    const menusBody = await menusRes.json() as { data: Array<{ id: string }> };
    expect(menusBody.data.map((m) => m.id)).toEqual(['course']);

    const boardRes = await request(`board?tenant_id=${DEFAULT_TENANT_ID}&from=2026-11-01&to=2026-11-02`);
    expect(boardRes.status).toBe(200);
    const boardBody = await boardRes.json() as { data: { entries: Array<{ id: string }> } };
    expect(boardBody.data.entries.map((e) => e.id)).toEqual(['r']);

    expect((await request(`reservations/foreign-r?tenant_id=${DEFAULT_TENANT_ID}`)).status).toBe(403);
    expect((await request(`reservations/foreign-r/confirmations?tenant_id=${DEFAULT_TENANT_ID}`)).status).toBe(403);
    expect((await request(`rotation?tenant_id=${DEFAULT_TENANT_ID}&storeId=foreign-store&date=2026-11-01`)).status).toBe(403);

    // ルート単体（featureEnforcementMiddlewareなし）で ?tenant_id 単独指定の書き込みが来た場合も 403 で止まること
    const directRestaurant = new Hono<Env>();
    directRestaurant.use('*', authMiddleware);
    directRestaurant.route('/', restaurantTest);
    const directReq = (p: string, method = 'GET', body?: unknown, tok = 'permissions-test-key') =>
      directRestaurant.request(`/api/restaurant-test/${p}`, {
        method,
        headers: { Authorization: `Bearer ${tok}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, baseEnv());

    expect((await directReq(`reservations/foreign-r/attendance?tenant_id=${DEFAULT_TENANT_ID}`, 'POST', {
      action: 'visited', expectedVersion: 1, requestId: `req-${role}`,
    })).status).toBe(403);
    expect((await directReq(`seat-waitlist/foreign-wait?tenant_id=${DEFAULT_TENANT_ID}`, 'DELETE')).status).toBe(403);

    const sessionBearer = await createSessionToken('permissions-staff', `sess-${role}`);
    expect((await directReq(`stores/foreign-store/select?tenant_id=${DEFAULT_TENANT_ID}`, 'POST', {}, sessionBearer)).status).toBe(403);
    expect((await request(`stores/foreign-store/select?account_id=a&tenant_id=${DEFAULT_TENANT_ID}`, 'POST', {}, sessionBearer)).status).toBe(403);

    if (role === 'admin') {
      expect((await directReq(`menus/foreign-course?tenant_id=${DEFAULT_TENANT_ID}`, 'PATCH', { name: '書き換え' })).status).toBe(403);
      expect((await directReq(`inventory/foreign-slot?tenant_id=${DEFAULT_TENANT_ID}`, 'PUT', {
        otaCapacity: 0, lineCapacity: 4, walkInCapacity: 2, sameDayCapacity: 2, expectedVersion: 1,
      })).status).toBe(403);
    }
  });
});

describe('関連機能の閲覧専用副作用・秘密値・代理ログイン送信制限', () => {
  it('閲覧のみ・管理画面からのスタンプ財布GETでDBに財布や初回ボーナスを書き込まない', async () => {
    fixture.raw.exec(`
      UPDATE staff_members SET role='admin', access_level='read_only' WHERE id='permissions-staff';
      INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active)
      VALUES('card-1','${DEFAULT_TENANT_ID}','スタンプ',json('{"slotCount":10,"maxPerVisit":3,"amountUnit":1000,"receiptBonus":2}'),1);
      INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES('card-1','a');
    `);
    const res = await request('/api/visit-stamps/cards/card-1/wallet?accountId=a&friendId=f');
    expect(res.status).toBe(200);
    expect(fixture.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_wallets').get()).toEqual({ n: 0 });
    expect(fixture.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_entries').get()).toEqual({ n: 0 });
  });

  it('閲覧のみの管理者・オーナーには予約経路の認証暗証番号PINと確認URLを返さない', async () => {
    fixture.raw.exec(`
      INSERT OR IGNORE INTO rt_media(id,code,name,parser_key,is_active) VALUES('m-hp-test','test_media_hp','テスト媒体','test_media_hp',1);
      INSERT INTO rt_media_verifications(id,store_id,media_id,method,status,pin,url,requester,received_at,expires_at)
      VALUES('ver-1','store','m-hp-test','pin','waiting','987654','https://secret-verify.example/token','requester@secret.example','2026-11-01T00:00:00Z','2099-01-01T00:00:00Z');
      UPDATE staff_members SET role='admin', access_level='read_only' WHERE id='permissions-staff';
    `);
    const res = await request('channels?account_id=a&storeId=store');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('987654');
    expect(text).not.toContain('https://secret-verify.example/token');
    expect(text).not.toContain('requester@secret.example');
    const body = JSON.parse(text) as { data: Array<{ id: string; verification: { pin: string | null; url: string | null } | null }> };
    expect(body.data.find((item) => item.id === 'm-hp-test')?.verification).toMatchObject({ pin: null, url: null });

    fixture.raw.prepare("UPDATE staff_members SET access_level='full' WHERE id='permissions-staff'").run();
    const writableBody = await (await request('channels?account_id=a&storeId=store')).json() as typeof body;
    expect(writableBody.data.find((item) => item.id === 'm-hp-test')?.verification)
      .toMatchObject({ pin: '987654', url: 'https://secret-verify.example/token', requester: 'requester@secret.example' });
  });

  it('一休の店舗番号は書込可の管理者だけが、見える店の分を数字で直せる', async () => {
    fixture.raw.exec("INSERT OR IGNORE INTO rt_media(id,code,name,parser_key,is_active) VALUES('media-ikyu','ikyu','一休','ikyu',1); UPDATE rt_media SET is_active=1 WHERE code='ikyu'");
    const save = (storeId: string, storeCode: string, code = 'ikyu') => request(`media-links/${code}/store-code?account_id=a`, 'PUT', { storeId, storeCode });
    fixture.raw.exec("UPDATE staff_members SET role='admin', access_level='read_only' WHERE id='permissions-staff'");
    expect((await save('store', '100001')).status).toBe(403);
    fixture.raw.exec("UPDATE staff_members SET role='staff', access_level='full' WHERE id='permissions-staff'");
    expect((await save('store', '100001')).status).toBe(403);
    fixture.raw.exec("UPDATE staff_members SET role='admin', account_scope='accounts' WHERE id='permissions-staff'; INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('permissions-staff','a',datetime('now'))");
    expect((await save('foreign-store', '100001')).status).toBe(400);
    expect((await save('store', '10a')).status).toBe(400);
    expect((await save('store', '100001', 'tabelog')).status).toBe(400);
    expect((await save('store', '100001')).status).toBe(200);
    const channels = await (await request('channels?account_id=a&storeId=store')).json() as { data: Array<{ code: string; storeCode?: string }> };
    expect(channels.data.find((item) => item.code === 'ikyu')?.storeCode).toBe('100001');
  });

  it('店頭掲示用押印QRは閲覧のみおよび閲覧権限のみの担当者に403を返し、書込可の管理者にだけ返す', async () => {
    fixture.raw.exec(`
      UPDATE line_accounts SET liff_id='123456-abcdef' WHERE id='a';
      INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,version)
      VALUES('card-qr','${DEFAULT_TENANT_ID}','スタンプ',json('{"slotCount":10,"maxPerVisit":3,"amountUnit":1000}'),1,1);
      INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES('card-qr','a');
      INSERT INTO visit_stamp_qr_codes(id,card_id,line_account_id,kind,token,issued_by,issued_at,card_version,base_count,status,request_id,session_id,generation)
      VALUES('qr-1','card-qr','a','storefront','secret-qr-token-xyz','seed','2026-11-01T00:00:00Z',1,1,'active','req-1','storefront',1);
    `);
    // 1. read_only admin -> 403
    fixture.raw.prepare("UPDATE staff_members SET role='admin', access_level='read_only' WHERE id='permissions-staff'").run();
    expect((await request('/api/visit-stamps/cards/card-qr/storefront-qr?accountId=a')).status).toBe(403);

    // 2. view-only staff -> 403
    fixture.raw.prepare("UPDATE staff_members SET role='staff', access_level='full' WHERE id='permissions-staff'").run();
    grant([], ['/visit-stamps']);
    expect((await request('/api/visit-stamps/cards/card-qr/storefront-qr?accountId=a')).status).toBe(403);

    // 3. writable admin -> 200
    fixture.raw.prepare("UPDATE staff_members SET role='admin', access_level='full' WHERE id='permissions-staff'").run();
    expect((await request('/api/visit-stamps/cards/card-qr/storefront-qr?accountId=a')).status).toBe(200);
  });

  it('テスト送信先候補は対象店舗にアクセス権のない他店舗専任スタッフを漏らさず、担当外アカウントを403にする', async () => {
    fixture.raw.exec(`
      UPDATE staff_members SET role='admin', account_scope='accounts' WHERE id='permissions-staff';
      INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('permissions-staff','a',datetime('now'));
      INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,assigned_line_account_id,line_user_id,is_active)
      VALUES
        ('staff-store-a','店A専任','staff','key-a','${DEFAULT_TENANT_ID}','accounts','a','Ua-staff',1),
        ('staff-store-b','店B専任秘密氏名','staff','key-b','${DEFAULT_TENANT_ID}','accounts','b','Ub-staff',1);
      INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at)
      VALUES('staff-store-a','a',datetime('now')),('staff-store-b','b',datetime('now'));
      INSERT INTO friends(id,line_account_id,line_user_id,display_name,is_following)
      VALUES
        ('fr-a','a','Ua-staff','店AのLINE',1),
        ('fr-b','b','Ub-staff','店Bの秘密LINE',1);
    `);
    const res = await request('/api/account-settings/test-recipient-login-users?accountId=a');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('店A専任');
    expect(text).not.toContain('店B専任秘密氏名');
    expect(text).not.toContain('店Bの秘密LINE');

    // tenantScopeMiddleware を通さない単体マウントでも担当外 accountId=b を 403 で拒否すること (L-4)
    const directApp = new Hono<Env>();
    directApp.use('*', authMiddleware);
    directApp.route('/', accountSettings);
    const directForbidden1 = await directApp.request('/api/account-settings/test-recipient-login-users?accountId=b', {
      headers: { Authorization: 'Bearer permissions-test-key' },
    }, baseEnv());
    expect(directForbidden1.status).toBe(403);
    const directForbidden2 = await directApp.request('/api/account-settings/test-recipients?accountId=b', {
      headers: { Authorization: 'Bearer permissions-test-key' },
    }, baseEnv());
    expect(directForbidden2.status).toBe(403);
  });

  it('代理ログイン書き込み中でも飲食店の対顧客LINE送信・Google外部公開・来店フォロー送信を遮断する', async () => {
    for (const [method, path] of [
      ['POST', '/api/restaurant-test/google/reviews/rev-1/reply'],
      ['POST', '/api/restaurant-test/google/posts/post-1/publish'],
      ['POST', '/api/restaurant-test/google/posts/post-1/instagram/retry'],
      ['POST', '/api/restaurant-test/google/changes/chg-1/send'],
      ['POST', '/api/restaurant-test/followups/store/request-start'],
      ['POST', '/api/restaurant-test/followups/store/engines/review/test-send'],
      ['POST', '/api/restaurant-test/followups/store/engines/review/start'],
    ] as const) {
      expect(isForbiddenWhileImpersonating(method, path), `${method} ${path}`).toBe(true);
    }

    // 代理ログイン（writeモード）中に notifyLine: true の手動予約作成も 403 で止めること
    const sessionBearer = await createSessionToken('permissions-staff', 'imp-raw-token');
    const tokenHash = await sha256Hex('imp-raw-token');
    fixture.raw.prepare("INSERT INTO platform_admins(staff_id, is_active) VALUES('permissions-staff', 1)").run();
    const imp = await startImpersonation(fixture.db, {
      staffId: 'permissions-staff',
      tenantId: DEFAULT_TENANT_ID,
      sessionTokenHash: tokenHash,
    });
    fixture.raw.prepare("UPDATE impersonation_sessions SET mode='write', write_started_at=datetime('now') WHERE id=?").run(imp.id);
    const notifyRes = await request('reservations/manual?account_id=a', 'POST', {
      storeId: 'store',
      customerName: '代理予約',
      guestCount: 2,
      startsAt: '2026-11-02T09:00:00Z',
      endsAt: '2026-11-02T11:00:00Z',
      source: 'phone',
      lineUid: 'Uf',
      notifyLine: true,
    }, sessionBearer);
    expect(notifyRes.status).toBe(403);
  });

  it('閲覧のみのオーナーではGoogle公開権限フラグがfalseになり、未作成店舗のGETでDBへINSERTしない', async () => {
    fixture.raw.exec(`
      UPDATE staff_members SET role='owner', access_level='read_only' WHERE id='permissions-staff';
      INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,is_active,tenant_id)
      VALUES('c','ch-c','未初期化店C','token','secret',1,'${DEFAULT_TENANT_ID}');
      INSERT INTO rt_google_posts(id,store_id,kind,summary,status)
      VALUES('gpost-1','store','standard','下書き本文','draft');
      INSERT INTO rt_google_changes(id,store_id,kind,source,summary,target_json,before_json,after_json,status)
      VALUES('gchg-1','store','special_hours','shortcut','時間変更','{}','{}','{}','draft');
    `);
    const sessionBearer = await createSessionToken('permissions-staff', 'ro-owner-google');

    // L-2: 未初期化の account_id=c を GET しても rt_stores が増えないこと
    const beforeCount = (fixture.raw.prepare('SELECT COUNT(*) AS n FROM rt_stores').get() as { n: number }).n;
    const uninitRes = await request('/api/restaurant-test/google/connections?account_id=c', 'GET', undefined, sessionBearer);
    expect(uninitRes.status).toBe(200);
    const afterCount = (fixture.raw.prepare('SELECT COUNT(*) AS n FROM rt_stores').get() as { n: number }).n;
    expect(afterCount).toBe(beforeCount);

    // M-4: read_only owner の各 Google 読取応答で公開フラグがすべて false であること
    const connRes = await request('/api/restaurant-test/google/connection?account_id=a', 'GET', undefined, sessionBearer);
    expect(connRes.status).toBe(200);
    expect((await connRes.json() as { permissions: { canPublishReply: boolean } }).permissions.canPublishReply).toBe(false);

    const postsRes = await request('/api/restaurant-test/google/posts?account_id=a', 'GET', undefined, sessionBearer);
    expect(postsRes.status).toBe(200);
    expect((await postsRes.json() as { permissions: { canPublish: boolean } }).permissions.canPublish).toBe(false);

    const postDetailRes = await request('/api/restaurant-test/google/posts/gpost-1?account_id=a', 'GET', undefined, sessionBearer);
    expect(postDetailRes.status).toBe(200);
    expect((await postDetailRes.json() as { canPublish: boolean }).canPublish).toBe(false);

    const changeDetailRes = await request('/api/restaurant-test/google/changes/gchg-1?account_id=a', 'GET', undefined, sessionBearer);
    expect(changeDetailRes.status).toBe(200);
    expect((await changeDetailRes.json() as { canSend: boolean }).canSend).toBe(false);
  });

  it('閲覧のみのデリバリー一覧GETは期限切れ受付停止を自動再開せず、管理者専用のデリバリー更新は担当者明示許可に載せない', async () => {
    for (const [method, path] of [
      ['POST', '/api/restaurant-test/delivery/menu-items/bulk-sold-out'],
      ['POST', '/api/restaurant-test/delivery/orders/ord-1/accept'],
      ['POST', '/api/restaurant-test/delivery/orders/ord-1/ready'],
      ['POST', '/api/restaurant-test/delivery/orders/ord-1/handed-over'],
    ] as const) {
      expect(isStaffExplicitAllow(method, path), `${method} ${path}`).toBe(false);
    }

    fixture.raw.exec(`
      UPDATE staff_members SET role='admin', access_level='read_only' WHERE id='permissions-staff';
      INSERT INTO rt_store_feature_flags(store_id, feature, enabled, created_at, updated_at) VALUES('store', 'delivery', 1, 1000, 1000);
      INSERT INTO rt_delivery_service_states(account_id, store_id, service, connection_status, intake_status, stop_until, version, created_at, updated_at)
      VALUES('a', 'store', 'demaecan', 'connected', 'stopped', 1000, 1, 1000, 1000);
    `);
    const sessionBearer = await createSessionToken('permissions-staff', 'ro-delivery');
    const res = await request('/api/restaurant-test/delivery/orders?account_id=a', 'GET', undefined, sessionBearer);
    expect(res.status).toBe(200);
    expect(fixture.raw.prepare("SELECT intake_status FROM rt_delivery_service_states WHERE store_id='store' AND service='demaecan'").get())
      .toEqual({ intake_status: 'stopped' });
    expect(fixture.raw.prepare('SELECT COUNT(*) AS n FROM rt_delivery_dispatches').get()).toEqual({ n: 0 });
  });

  it('管理用の機能設定GETは担当者を403で拒否し、一般担当者向けの表示可否口で200を返す', async () => {
    expect((await request('/api/settings/features?account_id=a')).status).toBe(403);
    expect((await request('/api/settings/features/visibility?account_id=a')).status).toBe(200);
  });
});
