import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordHeadquartersCharge, syncAgencyRewards } from '@line-crm/db';
import { app } from '../index.js';
import { totpAtStep } from '../lib/totp.js';
import { sha256Hex } from '../middleware/auth.js';
import { encryptTotpSecret } from '../lib/totp.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const mail = vi.hoisted(() => ({ sendPlainMail: vi.fn(async (_env: unknown, _message: { to: string; subject: string; body: string }) => {}) }));
vi.mock('../services/plain-mail.js', () => ({ sendPlainMail: mail.sendPlainMail }));
vi.mock('../services/turnstile.js', async (original) => ({ ...await original<typeof import('../services/turnstile.js')>(), verifyTurnstile: async () => ({ ok: true }) }));

const ORIGIN = 'https://admin.example.net';
const KEY = 'test-master-key-which-is-longer-than-32-characters';
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const PASSWORD = 'Agency-Passw0rd!';
let fixture: SqliteD1;

type Json = { success: boolean; error?: string; code?: string; data: any };
async function call(method: string, path: string, options: { token?: string; body?: unknown } = {}) {
  const response = await app.request(`https://api.example.com${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(options.token ? { Authorization: `Bearer lh_session:${options.token}` } : {}), ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  }, { DB: fixture.db, ADMIN_ORIGIN: ORIGIN, ADMIN_PUBLIC_URL: ORIGIN, WORKER_URL: 'https://api.example.com', ADMIN_ALLOW_CROSS_SITE: 'true', TOTP_ENCRYPTION_KEY: KEY } as Env['Bindings']);
  return { status: response.status, json: await response.json().catch(() => null) as Json };
}
async function member(id: string, input: { tenant?: string; role?: string; access?: string; email?: string } = {}) {
  fixture.raw.prepare(`INSERT INTO staff_members (id, name, email, role, access_level, api_key, tenant_id, totp_secret_enc, totp_enabled_at, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'x')`)
    .run(id, id, input.email ?? `${id}@example.com`, input.role ?? 'owner', input.access ?? 'full', `key-${id}`, input.tenant ?? null, await encryptTotpSecret(SECRET, KEY), new Date().toISOString());
  const hash = await sha256Hex(`token-${id}`);
  fixture.raw.prepare('INSERT INTO admin_sessions (token_hash, staff_id, expires_at) VALUES (?, ?, ?)').run(hash, id, new Date(Date.now() + 3_600_000).toISOString());
  fixture.raw.prepare('INSERT INTO platform_settings (key, value) VALUES (?, ?)').run(`auth.mfa.session:${hash}`, id);
  return `token-${id}`;
}
function invoice(id: string, tenant: string, paidAt: string, paid: number, input: { refunded?: number; interval?: string | null; subscription?: string } = {}) {
  fixture.raw.prepare(`INSERT INTO billing_invoices (id, tenant_id, status, amount_paid, amount_due, amount_refunded, interval, subscription_id, paid_at, synced_at, created_at)
    VALUES (?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, tenant, paid, paid, input.refunded ?? 0, input.interval === undefined ? 'month' : input.interval, input.subscription ?? null, paidAt, paidAt, paidAt);
}
const inviteToken = () => decodeURIComponent(/#invite=(\S+)/.exec(mail.sendPlainMail.mock.calls.at(-1)![1].body)![1]!);

let ops: string;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T12:00:00+09:00') });
  mail.sendPlainMail.mockClear();
  fixture = createTestD1({ foreignKeys: true, now: () => new Date() });
  fixture.raw.exec("INSERT INTO tenants (id, name, plan_status) VALUES ('shop', '見本カフェ', 'active'), ('other', '見本サロン', 'active')");
  ops = await member('ops');
  fixture.raw.prepare("INSERT INTO platform_admins (staff_id, is_active, activation_state) VALUES ('ops', 1, 'active')").run();
});
afterEach(() => { vi.useRealTimers(); fixture.raw.close(); });

async function addAgency(email = 'agency@example.com') {
  const created = await call('POST', '/api/ops/agencies', { token: ops, body: { name: '見本パートナーズ', contactName: '山田 太郎', email } });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return created.json.data.id as string;
}
async function acceptInvite(token = inviteToken()) {
  const accepted = await call('POST', '/api/auth/agency-invite/accept', { body: { token, name: '山田 太郎', password: PASSWORD } });
  expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
  const challengeToken = accepted.json.data.challengeToken as string;
  const setup = await call('POST', '/api/auth/two-factor/setup', { body: { challengeToken } });
  const secret = (setup.json.data.manualKey as string).replaceAll(' ', '');
  const confirmed = await call('POST', '/api/auth/two-factor/setup/confirm', { body: { challengeToken, code: await totpAtStep(secret, Math.floor(Date.now() / 30_000)) } });
  expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
  return confirmed.json.data.sessionToken as string;
}
const linkCode = (id: string) => (fixture.raw.prepare('SELECT link_code FROM agencies WHERE id = ?').get(id) as { link_code: string }).link_code;
const setStandard = (percent = 20) => call('PUT', '/api/ops/rates/agency-reward', { token: ops, body: { percent, base: 'basic', months: 12, reason: '初めの設定' } });
const attach = (agencyId: string, tenant = 'shop') => fixture.raw.prepare(`INSERT INTO registration_applications
  (id, company_name, contact_name, email, phone, referral_source, status, tenant_id, agency_id, created_at, updated_at) VALUES (?, 'x', 'x', ?, '0', '代理店の紹介', 'activated', ?, ?, '2026-10-01T00:00:00+09:00', '2026-10-01T00:00:00+09:00')`)
  .run(`app-${tenant}`, `${tenant}@example.com`, tenant, agencyId);

describe('代理店の招待とログイン', () => {
  it('追加 → 招待 → パスワード → 二段階認証で、自分の画面だけに入れる', async () => {
    const id = await addAgency();
    expect((await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data).toMatchObject({ status: 'invited', link: `${ORIGIN}/register?a=${linkCode(id)}` });
    const invite = inviteToken();
    expect((await call('GET', `/api/auth/agency-invite/check?token=${encodeURIComponent(invite)}`)).json.data).toEqual({ email: 'agency@example.com', name: '山田 太郎', needsPassword: true });
    const token = await acceptInvite(invite);
    expect((await call('GET', '/api/agency/home', { token })).json.data).toMatchObject({ name: '見本パートナーズ', linkActive: true, months: [], referrals: [] });
    expect((await call('GET', '/api/auth/session', { token })).json.data).toMatchObject({ agencyOnly: true, platformAdmin: false });
    expect((await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data.status).toBe('active');
    // 使い終わった招待は、もう使えない。
    expect((await call('POST', '/api/auth/agency-invite/accept', { body: { token: invite, name: 'x', password: PASSWORD } })).status).toBe(410);
  });

  it('店・統括・運営のAPIは、読むだけの口も含めて使えない', async () => {
    await addAgency();
    const token = await acceptInvite();
    for (const path of ['/api/ops/agencies', '/api/ops/rates', '/api/staff', '/api/staff/me', '/api/tenants/me', '/api/line-accounts', '/api/friends', '/api/hq/billing/summary', '/api/restaurant-test/stores']) {
      expect((await call('GET', path, { token })).status, path).toBe(403);
    }
    expect((await call('POST', '/api/ops/agencies', { token, body: {} })).status).toBe(403);
  });

  it('代理店でない人・APIキー・招待の途中の人は、代理店の画面を読めない', async () => {
    await addAgency();
    expect((await call('GET', '/api/agency/home')).status).toBe(401);
    expect((await call('GET', '/api/agency/home', { token: ops })).status).toBe(403);
    expect((await call('GET', '/api/agency/home', { token: await member('owner', { tenant: 'shop' }) })).status).toBe(403);
  });

  it('期限切れの招待と、新しい招待を送る前のリンクは使えない', async () => {
    const id = await addAgency();
    const first = inviteToken();
    expect((await call('POST', `/api/ops/agencies/${id}/resend-invite`, { token: ops, body: {} })).status).toBe(200);
    expect((await call('GET', `/api/auth/agency-invite/check?token=${encodeURIComponent(first)}`)).status).toBe(404);
    const second = inviteToken();
    vi.setSystemTime(new Date('2027-01-04T12:00:01+09:00'));
    expect((await call('GET', `/api/auth/agency-invite/check?token=${encodeURIComponent(second)}`)).json).toMatchObject({ error: { code: 'expired' } });
  });

  it('店も使っている人は、店の権限を変えずに代理店の画面にも入れる', async () => {
    const token = await member('both', { tenant: 'shop', role: 'staff', email: 'both@example.com' });
    await addAgency('both@example.com');
    expect((await call('GET', '/api/agency/home', { token })).status).toBe(403);
    const accepted = await call('POST', '/api/auth/agency-invite/accept', { body: { token: inviteToken() } });
    expect(accepted.json.data).toMatchObject({ twoFactor: true, twoFactorSetup: false });
    expect((await call('GET', '/api/agency/home', { token })).status).toBe(200);
    expect(fixture.raw.prepare("SELECT role, role_bundle, tenant_id FROM staff_members WHERE id = 'both'").get()).toEqual({ role: 'staff', role_bundle: null, tenant_id: 'shop' });
    expect((await call('GET', '/api/staff/me', { token })).status).toBe(200);
  });

  it('止めた権限者のメールでは追加できない。メールを変えると前の人は入れない', async () => {
    await member('left', { tenant: 'shop', email: 'left@example.com' });
    fixture.raw.exec("UPDATE staff_members SET is_active = 0 WHERE id = 'left'");
    expect((await call('POST', '/api/ops/agencies', { token: ops, body: { name: 'x', contactName: 'y', email: 'left@example.com' } })).status).toBe(409);
    const id = await addAgency();
    const token = await acceptInvite();
    const changed = await call('PATCH', `/api/ops/agencies/${id}`, { token: ops, body: { name: '見本パートナーズ', contactName: '佐藤', email: 'new@example.com' } });
    expect(changed.json.data.mailSent).toBe(true);
    expect((await call('GET', '/api/agency/home', { token })).status).toBe(401);
    expect(mail.sendPlainMail.mock.calls.at(-1)![1].to).toBe('new@example.com');
  });
});

describe('同じ人が店も使う時', () => {
  it('店が止めた人は、代理店の招待でも、招待の送り直しでも戻らない', async () => {
    await member('both', { tenant: 'shop', email: 'both@example.com' });
    const id = await addAgency('both@example.com');
    const invite = inviteToken();
    fixture.raw.exec("UPDATE staff_members SET is_active = 0 WHERE id = 'both'");
    expect((await call('GET', `/api/auth/agency-invite/check?token=${encodeURIComponent(invite)}`)).status).toBe(404);
    expect((await call('POST', '/api/auth/agency-invite/accept', { body: { token: invite } })).status).toBe(404);
    expect((await call('POST', `/api/ops/agencies/${id}/resend-invite`, { token: ops, body: {} })).status).toBe(409);
    expect(fixture.raw.prepare("SELECT is_active FROM staff_members WHERE id = 'both'").get()).toEqual({ is_active: 0 });
  });

  it('ログインのメールが変わったら、前のメールの招待は使えない。いまのメールに直すと送り直せる', async () => {
    await member('both', { tenant: 'shop', email: 'both@example.com' });
    const id = await addAgency('both@example.com');
    const old = inviteToken();
    fixture.raw.exec("UPDATE staff_members SET email = 'moved@example.com' WHERE id = 'both'");
    expect((await call('POST', '/api/auth/agency-invite/accept', { body: { token: old } })).status).toBe(404);
    expect((await call('POST', `/api/ops/agencies/${id}/resend-invite`, { token: ops, body: {} })).status).toBe(409);
    const changed = await call('PATCH', `/api/ops/agencies/${id}`, { token: ops, body: { name: 'x', contactName: 'y', email: 'moved@example.com' } });
    expect(changed.json.data).toMatchObject({ mailSent: true });
    expect((await call('POST', '/api/auth/agency-invite/accept', { body: { token: inviteToken() } })).status).toBe(200);
    expect(fixture.raw.prepare("SELECT is_active FROM staff_members WHERE id = 'both'").get()).toEqual({ is_active: 1 });
  });

  it('代理店の人が後から店を登録すると、同じログインが店のオーナーになり、代理店の画面も使える', async () => {
    const id = await addAgency();
    const before = await acceptInvite();
    fixture.raw.exec("INSERT INTO registration_applications (id, company_name, contact_name, email, phone, referral_source, status, created_at, updated_at) VALUES ('app-self', '山田商店', '山田 太郎', 'agency@example.com', '0', 'x', 'approved', '2026-12-01', '2026-12-01')");
    fixture.raw.prepare("INSERT INTO auth_email_tokens (id, purpose, email, token_hash, application_id, expires_at, created_at) VALUES ('t', 'signup', 'agency@example.com', ?, 'app-self', '2027-01-01T00:00:00+09:00', '2026-12-27')").run(await sha256Hex('signup-token-for-agency-person'));
    const done = await call('POST', '/api/auth/register/complete', { body: { token: 'signup-token-for-agency-person', password: PASSWORD } });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    expect(done.json.data).toMatchObject({ twoFactor: true, twoFactorSetup: false });
    const rows = fixture.raw.prepare("SELECT s.id, s.role, s.access_level, s.account_scope, s.role_bundle, s.tenant_id, a.id AS agency FROM staff_members s LEFT JOIN agencies a ON a.staff_id = s.id WHERE s.email = 'agency@example.com'").all();
    expect(rows).toEqual([expect.objectContaining({ role: 'owner', access_level: 'full', account_scope: 'all', role_bundle: null, tenant_id: done.json.data.tenantId, agency: id })]);
    expect((await call('GET', '/api/agency/home', { token: before })).status).toBe(401);
  });

  it('ログインが消えた代理店にも、招待を送り直せる', async () => {
    const id = await addAgency();
    fixture.raw.exec("DELETE FROM staff_members WHERE email = 'agency@example.com'");
    expect((await call('POST', `/api/ops/agencies/${id}/resend-invite`, { token: ops, body: {} })).status).toBe(200);
    expect((await call('GET', '/api/agency/home', { token: await acceptInvite() })).status).toBe(200);
  });

  it('代理店の人は、運営メンバーに招待できない', async () => {
    await addAgency();
    fixture.raw.prepare("UPDATE admin_sessions SET step_up_at = ? WHERE staff_id = 'ops'").run(new Date().toISOString());
    expect((await call('POST', '/api/ops/members', { token: ops, body: { email: 'agency@example.com' } })).status).toBe(409);
  });
});

describe('登録リンク', () => {
  const application = (extra: Record<string, unknown>) => ({ companyName: '見本美容室', contactName: '見本 花子', email: 'shop@example.com', phone: '03-0000-0000', agreed: true, turnstileToken: 'x', ...extra });

  it('リンクから来た申し込みに代理店が付き、使えないリンクはふつうの申し込みになる', async () => {
    const id = await addAgency();
    const code = linkCode(id);
    expect(code).toMatch(/^\d{10}$/);
    expect((await call('GET', `/api/auth/register/agency?code=${code}`)).json.data).toEqual({ name: '見本パートナーズ' });
    expect((await call('POST', '/api/auth/register/request', { body: application({ agencyCode: code }) })).status).toBe(200);
    const list = (await call('GET', '/api/ops/applications', { token: ops })).json.data;
    expect(list[0]).toMatchObject({ company_name: '見本美容室', referral_source: '代理店の紹介', agency_id: id, agency_name: '見本パートナーズ' });
    expect((await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data.referrals).toMatchObject([{ companyName: '見本美容室', status: 'applied' }]);

    const renewed = (await call('POST', `/api/ops/agencies/${id}/link`, { token: ops, body: {} })).json.data.link as string;
    expect(renewed).not.toContain(code);
    expect((await call('GET', `/api/auth/register/agency?code=${code}`)).status).toBe(404);
    expect((await call('POST', '/api/auth/register/request', { body: application({ email: 'b@example.com', agencyCode: code }) })).status).toBe(200);
    expect(fixture.raw.prepare("SELECT agency_id FROM registration_applications WHERE email = 'b@example.com'").get()).toEqual({ agency_id: null });

    await call('PUT', `/api/ops/agencies/${id}/status`, { token: ops, body: { status: 'stopped' } });
    expect((await call('GET', `/api/auth/register/agency?code=${renewed.slice(-10)}`)).status).toBe(404);
  });

  it('きっかけを選ばない申し込みは今までどおり断り、数字の当てずっぽうは回数で止める', async () => {
    expect((await call('POST', '/api/auth/register/request', { body: application({}) })).status).toBe(400);
    expect((await call('POST', '/api/auth/register/request', { body: application({ referralSource: '代理店の紹介' }) })).status).toBe(400);
    const statuses = [];
    for (let i = 0; i < 61; i += 1) statuses.push((await call('GET', `/api/auth/register/agency?code=${String(i).padStart(10, '0')}`)).status);
    expect(statuses.at(-2)).toBe(404);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('報酬', () => {
  it('入金から自動で計算し、運営と代理店に同じ数字を出す。よその代理店には出さない', async () => {
    const id = await addAgency();
    const token = await acceptInvite();
    attach(id);
    invoice('in_oct', 'shop', '2026-10-31T23:30:00+09:00', 35_200);
    invoice('in_dec', 'shop', '2026-12-10T00:00:00+09:00', 35_200);
    invoice('in_other', 'other', '2026-12-10T00:00:00+09:00', 99_000);
    // 割合が決まっていない月は数えない。決めた月（12月）の入金から数える。
    expect((await syncAgencyRewards(fixture.db, new Date())).added).toBe(0);
    expect((await setStandard()).json.data.effectiveMonth).toBe('2026-12');
    const home = (await call('GET', '/api/agency/home', { token })).json.data;
    expect(home.months).toEqual([{ month: '2026-12', status: 'counting', companies: 1, paidAmount: 32_000, reward: 6_400, payOn: '2027-02-28', lines: [{ companyName: '見本カフェ', paidAmount: 32_000, reward: 6_400 }] }]);
    expect(home.referrals).toMatchObject([{ companyName: '見本カフェ', status: 'active', rewardUntil: '2027-09-30' }]);
    expect((await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data.months).toEqual(home.months);
    expect(JSON.stringify(home)).not.toContain('見本サロン');
    expect(JSON.stringify(home)).not.toContain('@');
    expect((await syncAgencyRewards(fixture.db, new Date())).added).toBe(0);

    const second = await addAgency('second@example.com');
    expect((await call('GET', `/api/ops/agencies/${second}`, { token: ops })).json.data.months).toEqual([]);
  });

  it('返金は増えた分だけを返した月から引き、締めた後の入金は次の月に足す', async () => {
    const id = await addAgency();
    attach(id);
    vi.setSystemTime(new Date('2026-10-01T00:00:00+09:00'));
    await setStandard();
    invoice('in_oct', 'shop', '2026-10-10T00:00:00+09:00', 35_200);
    vi.setSystemTime(new Date('2026-11-20T00:00:00+09:00'));
    // 10月は11月5日に締まっているので、11月に入る。
    await syncAgencyRewards(fixture.db, new Date());
    fixture.raw.exec("UPDATE billing_invoices SET amount_refunded = 17600 WHERE id = 'in_oct'");
    vi.setSystemTime(new Date('2026-12-27T00:00:00+09:00'));
    await syncAgencyRewards(fixture.db, new Date());
    fixture.raw.exec("UPDATE billing_invoices SET amount_refunded = 35200 WHERE id = 'in_oct'");
    await syncAgencyRewards(fixture.db, new Date());
    await syncAgencyRewards(fixture.db, new Date());
    const months = (await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data.months;
    expect(months.map((row: { month: string; reward: number }) => [row.month, row.reward])).toEqual([['2026-12', 0], ['2026-11', 6_400]]);
    expect(fixture.raw.prepare("SELECT refunded_total_yen AS total, reward_yen AS reward FROM agency_reward_entries WHERE kind = 'refund' ORDER BY total").all())
      .toEqual([{ total: 17_600, reward: -3_200 }, { total: 35_200, reward: -3_200 }]);
  });

  it('追加料金の契約は統括の分だけ、年払いの LINE 追加は期間の分だけを数える。同じ月の2件も別の行になる', async () => {
    const id = await addAgency();
    attach(id);
    await call('PUT', '/api/ops/rates/agency-reward', { token: ops, body: { percent: 20, base: 'basic', months: 3, reason: 'x' } });
    fixture.raw.exec("INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, options_subscription_id, created_at, updated_at) VALUES ('shop', '{}', 'year', 'sub_options', '2026-12-01', '2026-12-01')");
    await recordHeadquartersCharge(fixture.db, 'shop', 0);
    vi.setSystemTime(new Date('2026-12-27T13:00:00+09:00'));
    await recordHeadquartersCharge(fixture.db, 'shop', 5_500);
    await recordHeadquartersCharge(fixture.db, 'shop', 5_500);
    expect(fixture.raw.prepare('SELECT COUNT(*) AS n FROM musubo_headquarters_charges').get()).toEqual({ n: 2 });
    invoice('in_core', 'shop', '2026-12-27T12:00:00+09:00', 132_000, { interval: 'year' });
    invoice('in_before', 'shop', '2026-12-27T12:30:00+09:00', 3_300, { subscription: 'sub_options' });
    invoice('in_options', 'shop', '2026-12-27T14:00:00+09:00', 8_800, { subscription: 'sub_options' });
    invoice('in_line', 'shop', '2026-12-27T15:00:00+09:00', 66_000, { interval: null });
    const addition = (kind: string, invoiceId: string) => fixture.raw.prepare(`INSERT INTO musubo_pending_additions (id, tenant_id, kind, status, amount_due_yen, price_snapshot_json, stripe_invoice_id, expires_at, created_at, updated_at)
      VALUES (?, 'shop', ?, 'activated', 0, ?, ?, 'x', 'x', 'x')`).run(invoiceId, kind, JSON.stringify({ annualPeriod: { end: '2027-06-01' } }), invoiceId);
    addition('line', 'in_line');
    invoice('in_slot', 'shop', '2026-12-27T16:00:00+09:00', 1_100, { interval: null });
    addition('linked_slot', 'in_slot');
    await syncAgencyRewards(fixture.db, new Date('2026-12-27T17:00:00+09:00'));
    expect(fixture.raw.prepare('SELECT invoice_id, base_yen, reward_yen, covered_months FROM agency_reward_entries ORDER BY rowid').all()).toEqual([
      { invoice_id: 'in_core', base_yen: 30_000, reward_yen: 6_000, covered_months: 3 },
      { invoice_id: 'in_options', base_yen: 5_000, reward_yen: 1_000, covered_months: null },
      { invoice_id: 'in_line', base_yen: 30_000, reward_yen: 6_000, covered_months: 3 },
    ]);
  });

  it('条件と付け替えは次の月の入金から。前の代理店の過去の月は残る', async () => {
    vi.setSystemTime(new Date('2026-10-01T00:00:00+09:00'));
    const first = await addAgency();
    const second = await addAgency('second@example.com');
    attach(first);
    await setStandard();
    invoice('in_oct', 'shop', '2026-10-10T00:00:00+09:00', 35_200);
    await syncAgencyRewards(fixture.db, new Date('2026-10-20T00:00:00+09:00'));
    const move = (body: Record<string, unknown>) => call('PUT', '/api/ops/tenants/shop/agency', { token: ops, body: { agencyId: second, reason: '担当の変更', ...body } });
    expect((await move({})).status).toBe(400);
    expect((await move({ told: true })).json.data.effectiveMonth).toBe('2026-11');
    expect((await call('PUT', `/api/ops/agencies/${second}/reward`, { token: ops, body: { percent: 30.5, base: 'all', months: null, reason: '特別' } })).json.data.effectiveMonth).toBe('2026-11');
    invoice('in_oct2', 'shop', '2026-10-25T00:00:00+09:00', 11_000);
    invoice('in_nov', 'shop', '2026-11-10T00:00:00+09:00', 35_200);
    await syncAgencyRewards(fixture.db, new Date('2026-11-04T00:00:00+09:00'));
    vi.setSystemTime(new Date('2026-11-12T00:00:00+09:00'));
    const detail = async (id: string) => (await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data;
    const [a, b] = [await detail(first), await detail(second)];
    expect(a.months.map((row: { month: string; reward: number }) => [row.month, row.reward])).toEqual([['2026-10', 8_400]]);
    expect(a.referrals).toEqual([]);
    expect(b.months.map((row: { month: string; reward: number }) => [row.month, row.reward])).toEqual([['2026-11', 9_760]]);
    expect(b).toMatchObject({ customRate: true, rate: { percent: 30.5, base: 'all', months: null }, standardRate: { percent: 20 } });
    expect((await call('GET', '/api/ops/rates', { token: ops })).json.data.agencyReward).toMatchObject({ percent: 20, customAgencies: 1 });
  });

  it('支払い済みは、確定した月・同じ金額・1回だけ。取り消すと確定に戻る', async () => {
    const id = await addAgency();
    attach(id);
    vi.setSystemTime(new Date('2026-10-01T00:00:00+09:00'));
    await setStandard();
    invoice('in_oct', 'shop', '2026-10-10T00:00:00+09:00', 35_200);
    await syncAgencyRewards(fixture.db, new Date());
    const pay = (body: Record<string, unknown>) => call('POST', `/api/ops/agencies/${id}/payouts`, { token: ops, body: { month: '2026-10', paidOn: '2026-10-01', amount: 6_400, ...body } });
    expect((await pay({})).status).toBe(409);
    vi.setSystemTime(new Date('2026-12-27T00:00:00+09:00'));
    expect((await pay({ amount: 6_399 })).status).toBe(409);
    expect((await pay({ paidOn: '2026-12-28' })).status).toBe(400);
    expect((await pay({ paidOn: '2026-02-30' })).status).toBe(400);
    expect((await pay({ paidOn: '2026-12-26' })).status).toBe(201);
    expect((await pay({ paidOn: '2026-12-26' })).status).toBe(409);
    expect((await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data).toMatchObject({ months: [{ status: 'paid', payOn: '2026-12-26' }], summary: { paidTotal: 6_400, next: null } });
    expect((await call('POST', `/api/ops/agencies/${id}/payouts/2026-10/cancel`, { token: ops, body: {} })).status).toBe(400);
    expect((await call('POST', `/api/ops/agencies/${id}/payouts/2026-10/cancel`, { token: ops, body: { reason: '日付の間違い' } })).status).toBe(200);
    expect((await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data.months[0].status).toBe('fixed');
  });

  it('見るだけの運営メンバーは変えられず、変えた事は操作の記録に残る', async () => {
    const id = await addAgency();
    const viewer = await member('viewer', { access: 'read_only' });
    fixture.raw.prepare("INSERT INTO platform_admins (staff_id, is_active, activation_state) VALUES ('viewer', 1, 'active')").run();
    expect((await call('GET', '/api/ops/agencies', { token: viewer })).status).toBe(200);
    for (const [method, path] of [['POST', '/api/ops/agencies'], ['PATCH', `/api/ops/agencies/${id}`], ['PUT', '/api/ops/rates/agency-reward'], ['PUT', `/api/ops/agencies/${id}/reward`],
      ['PUT', `/api/ops/agencies/${id}/status`], ['POST', `/api/ops/agencies/${id}/link`], ['POST', `/api/ops/agencies/${id}/payouts`], ['PUT', '/api/ops/tenants/shop/agency']] as const) {
      expect((await call(method, path, { token: viewer, body: {} })).status, path).toBe(403);
    }
    await setStandard();
    for (const percent of [-1, 101, 20.55, '20', null]) {
      expect((await call('PUT', '/api/ops/rates/agency-reward', { token: ops, body: { percent, base: 'basic', months: null, reason: 'x' } })).status).toBe(400);
    }
    expect(fixture.raw.prepare("SELECT action FROM platform_audit_logs WHERE action LIKE 'agency.%' ORDER BY created_at, rowid").all()).toEqual([{ action: 'agency.create' }, { action: 'agency.reward.change' }]);
  });
});
