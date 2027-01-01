import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { sha256Hex } from '../middleware/auth.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';

/*
 *。本人のメール変更は確認メールを経て確定する契約試験。
 * 実D1で通し、即時切り替えをしないこと・使い切り・期限・旧宛先への
 * 知らせを確かめる。
 */
const mail = vi.hoisted(() => ({
  sendStaffInviteEmail: vi.fn(),
  sendStaffLineLinkEmail: vi.fn(),
  sendStaffEmailChangeConfirmEmail: vi.fn(),
  sendStaffEmailChangeNoticeEmail: vi.fn(),
  sendStaffEmailChangeCompletedEmail: vi.fn(),
}));
vi.mock('../services/staff-invite.js', () => mail);

const noticeMail = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../services/operation-notifications.js', () => ({sendOperationEmail: noticeMail}));
vi.mock('../services/feature-enforcement.js', () => ({featureJobCanRun: async () => true}));
import {dispatchOperatorEvent, recipientPreview} from '../services/operator-notification-dispatch.js';
import {sendRestaurantStaffNotice} from '../services/restaurant-staff-notice-mail.js';

const { staff } = await import('./staff.js');

const NOW = '2026-09-08T01:00:00.000Z';
const DAY_MS = 24 * 60 * 60 * 1000;
let testDb: ReturnType<typeof createTestD1>;

function app(selfId = 'self-1', role: 'owner' | 'admin' | 'staff' = 'admin') {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', {
      id: selfId, name: '本人', role, readOnly: false,
      permissionKeys: [],
    });
    await next();
  });
  instance.route('/', staff);
  return instance;
}

function bindings(): Env['Bindings'] {
  return {
    DB: testDb.db,
    ADMIN_PUBLIC_URL: 'https://admin.example.com',
  } as Env['Bindings'];
}

function changeRow(id: string): {
  email: string | null; email_change_new: string | null;
  email_change_token_hash: string | null; email_change_expires_at: string | null;
} {
  return testDb.raw.prepare(
    'SELECT email, email_change_new, email_change_token_hash, email_change_expires_at FROM staff_members WHERE id = ?',
  ).get(id) as {
    email: string | null; email_change_new: string | null;
    email_change_token_hash: string | null; email_change_expires_at: string | null;
  };
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  testDb = createTestD1();
  Object.values(mail).forEach((fn) => { fn.mockReset(); fn.mockResolvedValue(undefined); });
  testDb.raw.prepare(
    `INSERT INTO staff_members
       (id, name, email, role, api_key, is_active, invite_status, email_verified_at)
     VALUES ('self-1', '本人', 'old@example.test', 'admin', 'self-key', 1, 'active', 'verified')`,
  ).run();
});

afterEach(() => {
  testDb.raw.close();
  vi.useRealTimers();
});

describe('本人のメール変更 (N-433)', () => {
  async function changeSelf(email = 'new@example.test', selfId = 'self-1', role: 'owner' | 'admin' | 'staff' = 'admin') {
    return app(selfId, role).request('/api/staff/self-1', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    }, bindings());
  }

  it('即時には切り替えず、新しい宛先へ確認リンク・旧宛先へ知らせを送る', async () => {
    const response = await changeSelf();
    expect(response.status).toBe(200);
    const body = await response.json() as { success: boolean; data: { email: string; emailChangePending: boolean; pendingEmail: string } };
    expect(body.data.email).toBe('old@example.test');
    expect(body.data.emailChangePending).toBe(true);
    expect(body.data.pendingEmail).toBe('new@example.test');

    const row = changeRow('self-1');
    expect(row.email).toBe('old@example.test');
    expect(row.email_change_new).toBe('new@example.test');
    expect(row.email_change_expires_at).toBe(new Date(Date.now() + DAY_MS).toISOString());
    expect(row.email_change_token_hash).toBeTruthy();

    expect(mail.sendStaffEmailChangeConfirmEmail).toHaveBeenCalledOnce();
    const confirm = mail.sendStaffEmailChangeConfirmEmail.mock.calls[0][1] as { email: string; confirmUrl: string };
    expect(confirm.email).toBe('new@example.test');
    expect(confirm.confirmUrl).toContain('/staff/email-change#token=');
    expect(mail.sendStaffEmailChangeNoticeEmail).toHaveBeenCalledOnce();
    expect((mail.sendStaffEmailChangeNoticeEmail.mock.calls[0][1] as { email: string }).email).toBe('old@example.test');
  });

  it('確認リンクで確定する。使い切りで2回目は410、旧宛先へ完了の知らせを送る', async () => {
    expect((await changeSelf()).status).toBe(200);
    const confirmUrl = (mail.sendStaffEmailChangeConfirmEmail.mock.calls[0][1] as { confirmUrl: string }).confirmUrl;
    const token = confirmUrl.split('#token=')[1];
    expect(token?.length).toBeGreaterThan(10);

    const confirm = await app().request('/api/staff/email-change/confirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    }, bindings());
    expect(confirm.status).toBe(200);

    const row = changeRow('self-1');
    expect(row.email).toBe('new@example.test');
    expect(row.email_change_new).toBeNull();
    expect(row.email_change_token_hash).toBeNull();
    expect(mail.sendStaffEmailChangeCompletedEmail).toHaveBeenCalledOnce();
    expect((mail.sendStaffEmailChangeCompletedEmail.mock.calls[0][1] as { email: string }).email).toBe('old@example.test');

    /* 使い切り。同じリンクをもう一度開いても410。 */
    const again = await app().request('/api/staff/email-change/confirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    }, bindings());
    expect(again.status).toBe(410);
  });

  it('期限切れのリンクは410', async () => {
    expect((await changeSelf()).status).toBe(200);
    const confirmUrl = (mail.sendStaffEmailChangeConfirmEmail.mock.calls[0][1] as { confirmUrl: string }).confirmUrl;
    const token = confirmUrl.split('#token=')[1];
    vi.setSystemTime(new Date(Date.now() + DAY_MS + 1000));
    const confirm = await app().request('/api/staff/email-change/confirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    }, bindings());
    expect(confirm.status).toBe(410);
    expect(changeRow('self-1').email).toBe('old@example.test');
  });

  it('確定の直前に取られたメールは409で断り、申し込みを消す', async () => {
    expect((await changeSelf()).status).toBe(200);
    testDb.raw.prepare(
      `INSERT INTO staff_members
         (id, name, email, role, api_key, is_active, invite_status)
       VALUES ('other-1', '別の人', 'new@example.test', 'staff', 'other-key', 1, 'active')`,
    ).run();
    const confirmUrl = (mail.sendStaffEmailChangeConfirmEmail.mock.calls[0][1] as { confirmUrl: string }).confirmUrl;
    const token = confirmUrl.split('#token=')[1];
    const confirm = await app().request('/api/staff/email-change/confirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    }, bindings());
    expect(confirm.status).toBe(409);
    expect(changeRow('self-1').email).toBe('old@example.test');
    expect(changeRow('self-1').email_change_token_hash).toBeNull();
  });

  it('管理者が他人のメールを変えるときは未確認へ切り替えて確認リンクを送る', async () => {
    testDb.raw.prepare(
      `INSERT INTO staff_members
         (id, name, email, role, api_key, is_active, invite_status)
       VALUES ('member-1', '対象の人', 'member@example.test', 'staff', 'member-key', 1, 'active')`,
    ).run();
    const response = await app('self-1', 'admin').request('/api/staff/member-1', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'member-new@example.test' }),
    }, bindings());
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { email: string; emailChangePending?: boolean } };
    expect(body.data.email).toBe('member-new@example.test');
    expect(body.data.emailChangePending).toBe(true);
    expect(mail.sendStaffEmailChangeConfirmEmail).toHaveBeenCalledOnce();
    expect(testDb.raw.prepare("SELECT email_verified_at FROM staff_members WHERE id='member-1'").get()).toEqual({email_verified_at:null});
  });

  it('同じメールの保存は確認を起こさない', async () => {
    const response = await changeSelf('OLD@example.test');
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { emailChangePending?: boolean } };
    expect(body.data.emailChangePending).toBeUndefined();
    expect(mail.sendStaffEmailChangeConfirmEmail).not.toHaveBeenCalled();
    expect(changeRow('self-1').email_change_token_hash).toBeNull();
  });

  it('自分のメールを空にはできない', async () => {
    const response = await app().request('/api/staff/self-1', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: null }),
    }, bindings());
    expect(response.status).toBe(400);
    expect(changeRow('self-1').email).toBe('old@example.test');
  });

  it('staff役割の本人変更でも確認メールを送る', async () => {
    const response = await changeSelf('staff-new@example.test', 'self-1', 'staff');
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { emailChangePending?: boolean } };
    expect(body.data.emailChangePending).toBe(true);
    expect(mail.sendStaffEmailChangeConfirmEmail).toHaveBeenCalledOnce();
  });
});

describe('管理者のメール変更と知らせの確認', () => {
  async function edit(email: string | null) {
    return app().request('/api/staff/member-1', {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})},bindings());
  }
  function seed() {
    noticeMail.mockClear();
    testDb.raw.exec(`INSERT INTO staff_members(id,name,email,email_verified_at,role,api_key) VALUES('member-1','対象','member@example.test','verified','staff','member-key');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','試験','fixture','fixture');
    INSERT INTO notification_rules(id,line_account_id,name,event_type,conditions,channels,is_active) VALUES('rule','a','試験','booking_created','{"recipientIds":["member-1"]}','["line"]',1);
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','試験');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','store','a');
    INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,staff_id) VALUES('membership','org','store','対象','store_manager','active','member-1');`);
  }
  async function notices(suffix: string) {
    await dispatchOperatorEvent(testDb.db, {} as never, {lineAccountId:'a',eventType:'booking_created',sourceEventId:suffix,executionMode:'automatic'});
    await sendRestaurantStaffNotice(bindings(),{accountId:'a',storeId:'store',membershipId:'membership',text:'試験',retryKey:suffix,noticeId:'restaurant-'+suffix});
  }
  it('変更直後は両方とも画面だけ、確認後は両方メールで届く', async () => {
    seed();
    expect((await edit('new@example.test')).status).toBe(200);
    await notices('before');
    expect(noticeMail).not.toHaveBeenCalled();
    expect(testDb.raw.prepare('SELECT count(*) n FROM notifications').get()).toEqual({n:2});
    const member=testDb.raw.prepare("SELECT * FROM staff_members WHERE id='member-1'").get();
    expect(recipientPreview(member as never,['email']).emailUnavailableReason).toBe('メールが未確認のため届きません');
    const version=(testDb.raw.prepare("SELECT policy_version n FROM staff_members WHERE id='member-1'").get() as {n:number}).n;
    const token=(mail.sendStaffEmailChangeConfirmEmail.mock.calls[0][1] as {confirmUrl:string}).confirmUrl.split('#token=')[1];
    expect((await app().request('/api/staff/email-change/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})},bindings())).status).toBe(200);
    expect(testDb.raw.prepare("SELECT policy_version n FROM staff_members WHERE id='member-1'").get()).toEqual({n:version+1});
    expect((await app().request('/api/staff/member-1',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'対象',expectedPolicyVersion:version})},bindings())).status).toBe(409);
    await notices('after');
    expect(noticeMail).toHaveBeenCalledTimes(2);
  });
  it('同じ値は確認済みを保ち、空からの登録は未確認になり、失敗しても再送できる', async () => {
    seed();
    expect((await edit(' MEMBER@EXAMPLE.TEST ')).status).toBe(200);
    expect(mail.sendStaffEmailChangeConfirmEmail).not.toHaveBeenCalled();
    expect(testDb.raw.prepare("SELECT email_verified_at FROM staff_members WHERE id='member-1'").get()).toEqual({email_verified_at:'verified'});
    await edit(null);
    mail.sendStaffEmailChangeConfirmEmail.mockRejectedValueOnce(new Error('delivery unavailable'));
    expect((await edit('new@example.test')).status).toBe(502);
    expect(testDb.raw.prepare("SELECT email_verified_at FROM staff_members WHERE id='member-1'").get()).toEqual({email_verified_at:null});
    expect((await edit('new@example.test')).status).toBe(200);
  });
  it('前の未使用リンクを無効にし、別会社の人は更新しない',async()=>{
    seed(); await edit('first@example.test');
    const token=(mail.sendStaffEmailChangeConfirmEmail.mock.calls[0][1] as {confirmUrl:string}).confirmUrl.split('#token=')[1];
    await edit('second@example.test');
    expect((await app().request('/api/staff/email-change/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})},bindings())).status).toBe(410);
    testDb.raw.exec("UPDATE staff_members SET tenant_id='another' WHERE id='member-1'");
    expect((await edit('blocked@example.test')).status).toBe(404);
  });
});
