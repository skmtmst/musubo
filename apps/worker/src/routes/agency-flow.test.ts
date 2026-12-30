import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agencyOverviews, listRewardPatterns, recordAgencyActiveCounts, recordHeadquartersCharge, syncAgencyRewards } from '@line-crm/db';
import { musuboPrice } from '@line-crm/shared';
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

async function addAgency(email = 'agency@example.com', patternId?: string) {
  const created = await call('POST', '/api/ops/agencies', { token: ops, body: { name: '見本パートナーズ', contactName: '山田 太郎', email, patternId } });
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
const PATTERNS = '/api/ops/agency-reward-patterns';
const terms = (input: Record<string, unknown> = {}) => ({ name: '基本', percent: 20, base: 'basic', months: 12, tiers: [], ...input });
async function addPattern(input: Record<string, unknown> = {}) {
  const created = await call('POST', PATTERNS, { token: ops, body: terms(input) });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return created.json.data.id as string;
}
const choose = (agencyId: string, patternId: string) => call('PUT', `/api/ops/agencies/${agencyId}/reward`, { token: ops, body: { patternId, reason: '条件の変更' } });
/** 代理店報酬を1つ作り、その代理店に付ける。はじめての時は今月から。 */
async function reward(agencyId: string, input: Record<string, unknown> = {}) {
  const patternId = await addPattern(input);
  const chosen = await choose(agencyId, patternId);
  expect(chosen.status, JSON.stringify(chosen.json)).toBe(200);
  return { patternId, effectiveMonth: chosen.json.data.effectiveMonth as string };
}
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
    for (const path of ['/api/ops/agencies', '/api/ops/agency-reward-patterns', '/api/staff', '/api/staff/me', '/api/tenants/me', '/api/line-accounts', '/api/friends', '/api/hq/billing/summary', '/api/restaurant-test/stores']) {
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
    expect((await reward(id)).effectiveMonth).toBe('2026-12');
    const home = (await call('GET', '/api/agency/home', { token })).json.data;
    expect(home.months).toEqual([{ month: '2026-12', status: 'counting', companies: 1, paidAmount: 32_000, reward: 6_400, payOn: '2027-02-28', lines: [{ companyName: '見本カフェ', paidAmount: 32_000, reward: 6_400 }] }]);
    expect(home.referrals).toMatchObject([{ companyName: '見本カフェ', status: 'active', rewardUntil: '2027-09-30' }]);
    expect((await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data.months).toEqual(home.months);
    expect(JSON.stringify(home)).not.toContain('見本サロン');
    expect(JSON.stringify(home)).not.toContain('@');
    expect((await syncAgencyRewards(fixture.db, new Date())).added).toBe(0);

    const second = await addAgency('second@example.com', (await call('GET', PATTERNS, { token: ops })).json.data[0].id);
    expect((await call('GET', `/api/ops/agencies/${second}`, { token: ops })).json.data.months).toEqual([]);
  });

  it('返金は増えた分だけを返した月から引き、締めた後の入金は次の月に足す', async () => {
    const id = await addAgency();
    attach(id);
    vi.setSystemTime(new Date('2026-10-01T00:00:00+09:00'));
    await reward(id);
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
    await reward(id, { months: 3 });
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
    await reward(first);
    invoice('in_oct', 'shop', '2026-10-10T00:00:00+09:00', 35_200);
    await syncAgencyRewards(fixture.db, new Date('2026-10-20T00:00:00+09:00'));
    const move = (body: Record<string, unknown>) => call('PUT', '/api/ops/tenants/shop/agency', { token: ops, body: { agencyId: second, reason: '担当の変更', ...body } });
    expect((await move({})).status).toBe(400);
    expect((await move({ told: true })).json.data.effectiveMonth).toBe('2026-11');
    expect((await reward(second, { name: '特別', percent: 30.5, base: 'all', months: null })).effectiveMonth).toBe('2026-10');
    invoice('in_oct2', 'shop', '2026-10-25T00:00:00+09:00', 11_000);
    invoice('in_nov', 'shop', '2026-11-10T00:00:00+09:00', 35_200);
    await syncAgencyRewards(fixture.db, new Date('2026-11-04T00:00:00+09:00'));
    vi.setSystemTime(new Date('2026-11-12T00:00:00+09:00'));
    const detail = async (id: string) => (await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data;
    const [a, b] = [await detail(first), await detail(second)];
    expect(a.months.map((row: { month: string; reward: number }) => [row.month, row.reward])).toEqual([['2026-10', 8_400]]);
    expect(a.referrals).toEqual([]);
    expect(b.months.map((row: { month: string; reward: number }) => [row.month, row.reward])).toEqual([['2026-11', 9_760]]);
    expect(b).toMatchObject({ pattern: { name: '特別' }, rate: { percent: 30.5, base: 'all', months: null, tiers: [] }, now: { percent: 30.5, active: 1 }, upcoming: null });
  });

  it('支払い済みは、確定した月・同じ金額・1回だけ。取り消すと確定に戻る', async () => {
    const id = await addAgency();
    attach(id);
    vi.setSystemTime(new Date('2026-10-01T00:00:00+09:00'));
    await reward(id);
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
    for (const [method, path] of [['POST', '/api/ops/agencies'], ['PATCH', `/api/ops/agencies/${id}`], ['POST', PATTERNS], ['PUT', `${PATTERNS}/x`], ['PUT', `${PATTERNS}/x/standard`], ['POST', `${PATTERNS}/x/delete`], ['PUT', `/api/ops/agencies/${id}/reward`],
      ['PUT', `/api/ops/agencies/${id}/status`], ['POST', `/api/ops/agencies/${id}/link`], ['POST', `/api/ops/agencies/${id}/payouts`], ['PUT', '/api/ops/tenants/shop/agency']] as const) {
      expect((await call(method, path, { token: viewer, body: {} })).status, path).toBe(403);
    }
    const { patternId } = await reward(id);
    for (const wrong of [{ percent: -1 }, { percent: 101 }, { percent: 20.55 }, { percent: '20' }, { percent: null }, { months: 61 }, { base: 'x' }, { name: ' ' }, { tiers: null },
      { tiers: [{ from: 1, percent: 30 }] }, { tiers: [{ from: 5, percent: 20 }] }, { tiers: [{ from: 5, percent: 25 }, { from: 5, percent: 30 }] },
      { tiers: [2, 3, 4, 5, 6].map((from) => ({ from, percent: 20 + from })) }]) {
      expect((await call('POST', PATTERNS, { token: ops, body: terms({ name: '別', ...wrong }) })).status, JSON.stringify(wrong)).toBe(400);
    }
    await call('PUT', `${PATTERNS}/${patternId}`, { token: ops, body: terms({ percent: 21, reason: '見直し' }) });
    expect(fixture.raw.prepare("SELECT action FROM platform_audit_logs WHERE action LIKE 'agency.%' ORDER BY created_at, rowid").all().map((row) => (row as { action: string }).action))
      .toEqual(['agency.create', 'agency.reward_pattern.create', 'agency.reward.change', 'agency.reward_pattern.update']);
  });
});

describe('代理店報酬', () => {
  const patterns = async () => (await call('GET', PATTERNS, { token: ops })).json.data as Array<{ id: string; name: string; standard: boolean; agencies: number; percent: number }>;
  const detail = async (id: string) => (await call('GET', `/api/ops/agencies/${id}`, { token: ops })).json.data;
  const months = async (id: string) => (await detail(id)).months.map((row: { month: string; reward: number }) => [row.month, row.reward]);

  it('最初の1つは標準になる。名前の重なりと、標準・使用中の削除は断る', async () => {
    const first = await addPattern();
    const second = await addPattern({ name: '優遇', percent: 35 });
    expect(await patterns()).toMatchObject([{ id: first, standard: true, agencies: 0 }, { id: second, standard: false, agencies: 0 }]);
    expect((await call('POST', PATTERNS, { token: ops, body: terms({ name: '優遇' }) })).status).toBe(409);
    expect((await call('PUT', `${PATTERNS}/${second}`, { token: ops, body: terms({ reason: 'x' }) })).status).toBe(409);
    expect((await call('POST', '/api/ops/agencies', { token: ops, body: { name: 'x', contactName: 'y', email: 'x@example.com' } })).status).toBe(400);
    const id = await addAgency('agency@example.com', second);
    expect(await detail(id)).toMatchObject({ pattern: { id: second, name: '優遇' }, rate: { percent: 35 }, now: { percent: 35, active: 0 }, upcoming: null });
    expect((await call('GET', '/api/ops/agencies', { token: ops })).json.data.rows).toMatchObject([{ pattern: '優遇', percent: 35 }]);
    expect((await call('PUT', `${PATTERNS}/${second}/standard`, { token: ops })).status).toBe(200);
    expect((await patterns()).map((row) => [row.id, row.standard])).toEqual([[second, true], [first, false]]);
    expect((await call('POST', `${PATTERNS}/${second}/delete`, { token: ops })).status).toBe(409);
    expect((await call('PUT', `${PATTERNS}/${first}/standard`, { token: ops })).status).toBe(200);
    // もう標準ではないが、使っている代理店がある。
    expect((await call('POST', `${PATTERNS}/${second}/delete`, { token: ops })).status).toBe(409);
    // 次の月から別の物に替えても、今月まで使うので、まだ消せない。
    expect((await choose(id, first)).json.data.effectiveMonth).toBe('2027-01');
    expect((await call('POST', `${PATTERNS}/${second}/delete`, { token: ops })).status).toBe(409);
    vi.setSystemTime(new Date('2027-01-02T00:00:00+09:00'));
    fixture.raw.exec("UPDATE admin_sessions SET expires_at = '2027-02-01T00:00:00Z'");
    expect((await call('POST', `${PATTERNS}/${second}/delete`, { token: ops })).status).toBe(200);
    expect((await choose(id, second)).status).toBe(409);
    expect((await call('POST', PATTERNS, { token: ops, body: terms({ name: '優遇' }) })).status).toBe(201);
  });

  it('中身の変更と選び直しは次の月から。代理店には、名前を出さずに予告する', async () => {
    const first = await addPattern();
    const id = await addAgency('agency@example.com', first);
    const token = await acceptInvite();
    expect((await call('PUT', `${PATTERNS}/${first}`, { token: ops, body: terms({ percent: 30, reason: '見直し' }) })).json.data.effectiveMonth).toBe('2027-01');
    expect(await detail(id)).toMatchObject({ rate: { percent: 20 }, now: { percent: 20 }, upcoming: { month: '2027-01', percent: 30, name: '基本', patternId: first } });
    const secret = await addPattern({ name: '社外秘の優遇', percent: 40 });
    await choose(id, secret);
    expect((await detail(id)).upcoming).toMatchObject({ percent: 40, patternId: secret });
    const home = await call('GET', '/api/agency/home', { token });
    expect(home.json.data).toMatchObject({ rate: { percent: 20 }, upcoming: { month: '2027-01', percent: 40 } });
    expect(JSON.stringify(home.json)).not.toMatch(/社外秘|基本"|patternId/);
    // まだ誰も使っていない物は、すぐ変わる。
    const unused = await addPattern({ name: '未使用' });
    expect((await call('PUT', `${PATTERNS}/${unused}`, { token: ops, body: terms({ name: '未使用', percent: 22, reason: 'x' }) })).json.data.effectiveMonth).toBe('2026-12');
    expect((await choose(id, first)).status).toBe(200);
    expect((await detail(id)).upcoming).toMatchObject({ percent: 30, patternId: first });
  });

  it('紹介の数は、毎月1日の時点で契約中の店だけを数え、その月の入金ぜんぶの割合を決める', async () => {
    vi.setSystemTime(new Date('2026-10-05T00:00:00+09:00'));
    const pattern = await addPattern({ name: '紹介の数で上がる', months: null, tiers: [{ from: 2, percent: 25 }, { from: 3, percent: 30 }] });
    const id = await addAgency('agency@example.com', pattern);
    fixture.raw.exec("INSERT INTO tenants (id, name, plan_status) VALUES ('late', '見本商店', 'past_due'), ('gone', '見本食堂', 'canceled'), ('free', '見本書店', 'trialing')");
    fixture.raw.exec("UPDATE tenants SET plan_updated_at = '2026-11-20T00:00:00+09:00' WHERE id = 'gone'");
    for (const tenant of ['shop', 'other', 'late', 'gone', 'free']) attach(id, tenant);
    for (const tenant of ['shop', 'other', 'gone']) invoice(`oct_${tenant}`, tenant, '2026-10-10T00:00:00+09:00', 11_000);
    invoice('oct_late', 'late', '2026-11-01T00:00:00+09:00', 11_000);
    await syncAgencyRewards(fixture.db, new Date('2026-10-20T00:00:00+09:00'));
    // 10月は途中で始めたので 0 社。11月1日は3社（11月1日0時ちょうどの入金はまだ入れない）、12月1日は解約の1社が減って、遅れている店が増えて3社。
    for (const month of ['11', '12']) invoice(`shop_${month}`, 'shop', `2026-${month}-10T00:00:00+09:00`, 11_000);
    await syncAgencyRewards(fixture.db, new Date('2026-12-27T00:00:00+09:00'));
    vi.setSystemTime(new Date('2026-12-27T00:00:00+09:00'));
    expect(fixture.raw.prepare('SELECT month, active FROM agency_active_counts ORDER BY month').all()).toEqual([
      { month: '2026-09', active: 0 }, { month: '2026-10', active: 0 }, { month: '2026-11', active: 3 }, { month: '2026-12', active: 3 }]);
    expect(fixture.raw.prepare("SELECT invoice_id, rate_permille FROM agency_reward_entries WHERE tenant_id = 'shop' ORDER BY paid_month").all())
      .toEqual([{ invoice_id: 'oct_shop', rate_permille: 200 }, { invoice_id: 'shop_11', rate_permille: 300 }, { invoice_id: 'shop_12', rate_permille: 300 }]);
    expect(await detail(id)).toMatchObject({ now: { percent: 30, active: 3 }, rate: { percent: 20, tiers: [{ from: 2, percent: 25 }, { from: 3, percent: 30 }] } });
    // もう数えた月は、後から店が減っても変えない。
    fixture.raw.exec("UPDATE tenants SET plan_status = 'canceled', plan_updated_at = '2026-11-01' WHERE id = 'other'");
    await syncAgencyRewards(fixture.db, new Date('2026-12-28T00:00:00+09:00'));
    expect((await detail(id)).now.active).toBe(3);
  });

  it('終わった後に再開した店は、数える時がその間なら入れない', async () => {
    const id = await addAgency('agency@example.com', await addPattern());
    attach(id);
    invoice('old', 'shop', '2026-08-10T00:00:00+09:00', 11_000);
    fixture.raw.exec(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, ended_at, resumed_at, created_at, updated_at)
      VALUES ('shop', '{}', 'month', 'active', '2026-10-20T00:00:00Z', '2026-11-20T00:00:00Z', '2026-08-01', '2026-08-01')`);
    for (const month of ['2026-10', '2026-11', '2026-12']) await recordAgencyActiveCounts(fixture.db, month, new Date());
    expect(fixture.raw.prepare('SELECT month, active FROM agency_active_counts WHERE active > 0 ORDER BY month').all()).toEqual([{ month: '2026-10', active: 1 }, { month: '2026-12', active: 1 }]);
  });

  it('月初めの2日は数を決めずに待ち、遅れて届いた月末の入金と、0時に終わった契約を正しく数える', async () => {
    const id = await addAgency('agency@example.com', await addPattern({ months: null, tiers: [{ from: 2, percent: 30 }] }));
    for (const tenant of ['shop', 'other']) attach(id, tenant);
    fixture.raw.exec("INSERT INTO tenants (id, name, plan_status) VALUES ('leaving', '見本食堂', 'exempt')");
    attach(id, 'leaving');
    fixture.raw.exec(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, termination_effective_at, created_at, updated_at)
      VALUES ('leaving', '{}', 'month', 'active', '2026-12-31T15:00:00Z', '2026-08-01', '2026-08-01')`);
    invoice('leaving', 'leaving', '2026-11-10T00:00:00+09:00', 11_000);
    invoice('shop', 'shop', '2026-12-10T00:00:00+09:00', 11_000);
    fixture.raw.exec("UPDATE admin_sessions SET expires_at = '2027-02-01T00:00:00Z'");
    vi.setSystemTime(new Date('2027-01-01T00:00:10+09:00'));
    expect((await detail(id)).now).toEqual({ percent: 20, active: 1 });
    invoice('late', 'other', '2026-12-31T23:59:00+09:00', 11_000);
    invoice('jan', 'shop', '2027-01-01T01:00:00+09:00', 110_000);
    await syncAgencyRewards(fixture.db, new Date('2027-01-01T06:00:00+09:00'));
    const jan = () => fixture.raw.prepare("SELECT reward_yen FROM agency_reward_entries WHERE invoice_id = 'jan'").get();
    expect(jan()).toBeUndefined();
    vi.setSystemTime(new Date('2027-01-03T06:00:00+09:00'));
    await syncAgencyRewards(fixture.db, new Date());
    expect((await detail(id)).now).toEqual({ percent: 30, active: 2 });
    expect(jan()).toEqual({ reward_yen: 30_000 });
  });

  it('先の月に決めてあった中身がある時に変えても、後の月で前の中身に戻らない', async () => {
    const [a, p] = [await addPattern({ name: 'A' }), await addPattern({ name: 'P' })];
    const id = await addAgency('agency@example.com', a);
    await choose(id, p);
    const edit = async (percent: number) => (await call('PUT', `${PATTERNS}/${p}`, { token: ops, body: terms({ name: 'P', percent, reason: 'x' }) })).json.data.effectiveMonth;
    expect(await edit(25)).toBe('2027-01');
    await choose(id, a);
    expect(await edit(10)).toBe('2026-12');
    expect((await patterns()).find((row) => row.id === p)?.percent).toBe(10);
    expect(await detail(await addAgency('second@example.com', p))).toMatchObject({ now: { percent: 10 }, upcoming: null });
  });

  it('利用を再開して追加料金の契約が替わっても、前の追加料金を基本料金として数えない', async () => {
    vi.setSystemTime(new Date('2026-02-01T00:00:00+09:00'));
    const id = await addAgency('agency@example.com', await addPattern());
    attach(id);
    fixture.raw.exec(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, options_subscription_id, created_at, updated_at)
      VALUES ('shop', '{}', 'month', 'sub_new', '2026-01-01', '2026-01-01');
      INSERT INTO musubo_past_options_subscriptions VALUES ('sub_old', 'shop', '2026-09-01')`);
    for (const month of ['02', '03']) invoice(`old_${month}`, 'shop', `2026-${month}-10T00:00:00+09:00`, 11_000, { subscription: 'sub_old' });
    invoice('aug', 'shop', '2026-08-10T00:00:00+09:00', 5_900, { subscription: 'sub_core' });
    await syncAgencyRewards(fixture.db, new Date('2026-10-20T00:00:00+09:00'));
    expect(fixture.raw.prepare('SELECT invoice_id, reward_yen FROM agency_reward_entries').all()).toEqual([{ invoice_id: 'aug', reward_yen: 1_072 }]);
    expect((await detail(id)).referrals).toMatchObject([{ rewardUntil: '2027-07-31' }]);
  });

  it('1件にまとめた請求では、友だちと連携の追加だけを基本料金から除く', async () => {
    vi.setSystemTime(new Date('2026-01-05T00:00:00+09:00'));
    const id = await addAgency('agency@example.com', await addPattern());
    attach(id);
    fixture.raw.exec(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, core_subscription_id, options_subscription_id, created_at, updated_at)
      VALUES ('shop', '{}', 'month', 'sub_one', 'sub_one', '2026-01-01', '2026-01-01');
      INSERT INTO musubo_headquarters_charges VALUES ('h', 'shop', 5500, '2026-01-01')`);
    // LINE 13,800円＋統括 5,500円＋友だち 1,100円。
    invoice('one', 'shop', '2026-02-10T00:00:00+09:00', 20_400, { subscription: 'sub_one' });
    // 追加の料金の額がまだ分からない間は、報酬を付けずに待つ。
    await syncAgencyRewards(fixture.db, new Date('2026-04-20T00:00:00+09:00'));
    expect(fixture.raw.prepare('SELECT COUNT(*) AS n FROM agency_reward_entries').get()).toEqual({ n: 0 });
    fixture.raw.exec("UPDATE billing_invoices SET options_yen = 6600 WHERE id = 'one'");
    await syncAgencyRewards(fixture.db, new Date('2026-04-20T00:00:00+09:00'));
    expect(fixture.raw.prepare('SELECT invoice_id, gross_yen, base_yen FROM agency_reward_entries').all())
      .toEqual([{ invoice_id: 'one', gross_yen: 20_400, base_yen: Math.floor(19_300 / 1.1) }]);
  });

  it('報酬は割引後に入金された額から計算し、無料と100%割引の月は続く期間を使わない', async () => {
    vi.setSystemTime(new Date('2026-01-05T00:00:00+09:00'));
    const id = await addAgency('agency@example.com', await addPattern());
    attach(id);
    fixture.raw.exec(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, options_subscription_id, created_at, updated_at)
      VALUES ('shop', '{}', 'month', 'sub_options', '2026-01-01', '2026-01-01')`);
    const price = (lineBasicDiscountPercent: number) => musuboPrice({ lineCount: 1, friendCountExcludingBlocked: 0, interval: 'month', lineBasicDiscountPercent }).lineBasicMonthlyYen;
    invoice('free', 'shop', '2026-01-10T00:00:00+09:00', 0);
    // 基本料金が0円の間に、友だちの追加料金だけを払う。
    invoice('friends', 'shop', '2026-02-10T00:00:00+09:00', 1_100, { subscription: 'sub_options' });
    invoice('zero', 'shop', '2026-02-10T00:00:00+09:00', price(100));
    invoice('half', 'shop', '2026-04-10T00:00:00+09:00', price(50));
    invoice('full', 'shop', '2026-07-10T00:00:00+09:00', price(0));
    invoice('last', 'shop', '2027-03-10T00:00:00+09:00', price(0));
    invoice('over', 'shop', '2027-04-10T00:00:00+09:00', price(0));
    await syncAgencyRewards(fixture.db, new Date('2027-04-20T00:00:00+09:00'));
    expect(fixture.raw.prepare('SELECT invoice_id, gross_yen, base_yen, reward_yen FROM agency_reward_entries ORDER BY paid_month').all()).toEqual([
      { invoice_id: 'half', gross_yen: 2_950, base_yen: 2_681, reward_yen: 536 },
      { invoice_id: 'full', gross_yen: 5_900, base_yen: 5_363, reward_yen: 1_072 },
      { invoice_id: 'last', gross_yen: 5_900, base_yen: 5_363, reward_yen: 1_072 },
    ]);
    expect((await detail(id)).referrals).toMatchObject([{ rewardUntil: '2027-03-31' }]);
  });

  it('年払いは入金した月の割合で1回だけ付け、後から紹介が増えても変えない', async () => {
    vi.setSystemTime(new Date('2026-11-05T00:00:00+09:00'));
    const id = await addAgency('agency@example.com', await addPattern({ months: null, tiers: [{ from: 2, percent: 25 }] }));
    attach(id);
    invoice('year', 'shop', '2026-11-10T00:00:00+09:00', 63_720, { interval: 'year' });
    await syncAgencyRewards(fixture.db, new Date('2026-11-20T00:00:00+09:00'));
    attach(id, 'other');
    invoice('second', 'other', '2026-11-25T00:00:00+09:00', 5_900);
    vi.setSystemTime(new Date('2026-12-27T00:00:00+09:00'));
    await syncAgencyRewards(fixture.db, new Date());
    expect((await detail(id)).now).toEqual({ percent: 25, active: 2 });
    expect(await months(id)).toEqual([['2026-12', 1_072], ['2026-11', 11_585]]);
  });
});

describe('前の条件からの引き継ぎ（857）', () => {
  it('標準は「基本」へ、代理店ごとの条件はその名前へ移り、どの月の割合も変わらない', async () => {
    const old = createTestD1({ foreignKeys: true });
    // 857 の前の形に戻してから、移行をそのまま流す。
    old.raw.exec(`DROP TABLE agency_reward_choices; DROP TABLE agency_reward_pattern_terms; DROP TABLE agency_active_counts; DROP TABLE agency_reward_patterns; DROP TABLE musubo_past_options_subscriptions;
      INSERT INTO agencies (id, name, contact_name, email, link_code, created_by, created_at, updated_at) VALUES
      ('a', '見本A', 'x', 'a@example.com', '1000000001', 'ops', '2026-10-01', 'x'), ('b', '見本B', 'x', 'b@example.com', '1000000002', 'ops', '2026-10-01', 'x'), ('c', '見本B', 'x', 'c@example.com', '1000000003', 'ops', '2026-10-01', 'x');
      INSERT INTO agency_reward_terms (id, agency_id, uses_standard, rate_permille, base, months, effective_month, reason, created_by, created_by_name, created_at) VALUES
      ('1', NULL, 0, 200, 'basic', 12, '2026-10', '初め', 'ops', '運営', '2026-10-01'), ('2', 'b', 0, 300, 'all', NULL, '2026-11', '特別', 'ops', '運営', '2026-10-02'),
      ('3', 'b', 1, NULL, 'basic', NULL, '2027-01', '戻す', 'ops', '運営', '2026-12-02'), ('4', NULL, 0, 220, 'basic', 12, '2027-01', '見直し', 'ops', '運営', '2026-12-03'), ('5', 'c', 0, 250, 'basic', 6, '2026-12', 'c', 'ops', '運営', '2026-11-03')`);
    old.raw.exec(readFileSync(new URL('../../../../packages/db/migrations/857_agency_reward_patterns.sql', import.meta.url), 'utf8'));
    expect((await listRewardPatterns(old.db, new Date('2026-12-27T00:00:00+09:00'))).map((row) => [row.name, row.standard, row.agencies, row.term.ratePermille])).toEqual([
      ['基本', true, 2, 220], ['見本B（1000000002）', false, 1, 300], ['見本B（1000000003）', false, 1, 250]]);
    const rate = async (now: string) => {
      const all = await agencyOverviews(old.db, ['a', 'b', 'c'], new Date(now));
      return ['a', 'b', 'c'].map((id) => all.get(id)!.now.ratePermille);
    };
    expect(await rate('2026-10-10T00:00:00+09:00')).toEqual([200, 200, 200]);
    expect(await rate('2026-12-10T00:00:00+09:00')).toEqual([200, 300, 250]);
    expect(await rate('2027-01-10T00:00:00+09:00')).toEqual([220, 220, 250]);
    old.raw.close();
  });
});
