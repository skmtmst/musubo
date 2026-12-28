import { Hono, type Context } from 'hono';
import {
  addAgencyRewardTerm, agencyOverviews, assignTenantAgency, cancelAgencyPayout, createAgency, createStaffMember,
  getActiveStaffByEmail, getAgency, getAgencyByEmail, getAgencyByStaffId, getStaffById, getStaffWithPasswordByEmail, getTenantAgency,
  latestEffective, listAgencies, listAgencyRewardTerms, recordAgencyPayout, recordPlatformAudit, renewAgencyLink,
  setAgencyInvite, setAgencyStatus, syncAgencyRewards, updateAgencyInfo, updateStaffMember,
  type PlatformAuditAction, type RewardTerm,
} from '@line-crm/db';
import { AGENCY_STAFF_BUNDLE, jstDate } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { sha256Hex } from '../middleware/auth.js';
import { requirePlatformAdmin, requirePlatformAdminWrite } from '../middleware/platform-admin.js';
import { clientIp, randomToken } from '../services/admin-session.js';
import { AGENCY_INVITE_TTL_MS, sendAgencyInviteMail } from '../services/agency-invite-mail.js';
import { adminPublicUrl, agencyHomeView, agencyLink, rewardRateView } from '../services/agency-view.js';
import { logger } from '@line-crm/shared/server';

/** 運営コンソールの「代理店」と「手数料・報酬の設定」。 */
export const opsAgencies = new Hono<Env>();
for (const path of ['/api/ops/agencies', '/api/ops/agencies/*', '/api/ops/rates', '/api/ops/rates/*', '/api/ops/tenants/:id/agency']) {
  opsAgencies.use(path, requirePlatformAdmin());
}

const NOT_FOUND = '代理店が見つかりません';
type Body = Record<string, unknown>;
const readBody = (c: Context<Env>) => c.req.json<Body>().then((value) => (value && typeof value === 'object' ? value : {}), () => ({} as Body));
const textOf = (value: unknown, max: number): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && text.length <= max ? text : null;
};
const bad = (c: Context<Env>, error: string, fields: string[]) => inputError(c, { success: false, error }, 400, fields);

async function audit(c: Context<Env>, action: PlatformAuditAction, detail: Record<string, unknown>, extra: { reason?: string; tenantId?: string; tenantName?: string } = {}) {
  const staff = c.get('staff');
  await recordPlatformAudit(c.env.DB, { staffId: staff.id, staffName: staff.name, action, detail, ip: clientIp(c), visibleToTenant: false, ...extra });
}

/** 画面の割合・対象・期間を確かめる。小数は1けたまで。 */
function rewardTermFrom(body: Body): RewardTerm | null {
  const { percent, base, months } = body;
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  const ratePermille = Math.round(percent * 10);
  if (Math.abs(ratePermille - percent * 10) > 1e-6) return null;
  if (base !== 'basic' && base !== 'all') return null;
  if (months !== null && !(Number.isInteger(months) && (months as number) >= 1 && (months as number) <= 60)) return null;
  return { ratePermille, base, months: months as number | null };
}

const latestTerm = (rows: Awaited<ReturnType<typeof listAgencyRewardTerms>>, agencyId: string | null) =>
  latestEffective(rows.filter((row) => row.agency_id === agencyId), '9999-12');
const termOf = (row: ReturnType<typeof latestTerm>): RewardTerm | null =>
  row && !row.uses_standard && row.rate_permille !== null ? { ratePermille: row.rate_permille, base: row.base, months: row.months } : null;

// ---------------------------------------------------------------------------
// 標準の条件
// ---------------------------------------------------------------------------

opsAgencies.get('/api/ops/rates', async (c) => {
  const rows = await listAgencyRewardTerms(c.env.DB);
  const standard = latestTerm(rows, null);
  const custom = [...new Set(rows.map((row) => row.agency_id))].filter((id) => id !== null && termOf(latestTerm(rows, id)) !== null).length;
  return c.json({ success: true, data: { agencyReward: {
    ...rewardRateView(termOf(standard)), updatedAt: standard?.created_at ?? null, updatedBy: standard?.created_by_name ?? null, customAgencies: custom,
  } } });
});

opsAgencies.put('/api/ops/rates/agency-reward', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const body = await readBody(c);
  const term = rewardTermFrom(body);
  if (!term) return bad(c, '報酬の割合と期間を確かめてください', ['percent', 'base', 'months']);
  const reason = textOf(body.reason, 200);
  if (!reason) return bad(c, '変える理由を入力してください', ['reason']);
  const staff = c.get('staff');
  const effectiveMonth = await addAgencyRewardTerm(c.env.DB, { agencyId: null, term, reason, staffId: staff.id, staffName: staff.name, now: new Date() });
  // はじめて割合を決めた時は、今月の入金がすぐ数字に出る。
  await syncAgencyRewards(c.env.DB, new Date());
  await audit(c, 'agency.reward.change', { standard: true, ...rewardRateView(term), effectiveMonth }, { reason });
  return c.json({ success: true, data: { effectiveMonth } });
});

// ---------------------------------------------------------------------------
// 一覧・詳細
// ---------------------------------------------------------------------------

opsAgencies.get('/api/ops/agencies', async (c) => {
  const agencies = await listAgencies(c.env.DB);
  const overviews = await agencyOverviews(c.env.DB, agencies.map((row) => row.id), new Date());
  const rows = agencies.map((row) => {
    const { summary } = overviews.get(row.id)!;
    return { id: row.id, name: row.name, status: row.state, referrals: summary.referrals, counting: summary.counting,
      nextAmount: summary.next?.amount ?? 0, nextPayOn: summary.next?.payOn ?? null, createdAt: row.created_at };
  });
  const nextPayOn = rows.map((row) => row.nextPayOn).filter((value): value is string => value !== null).sort()[0] ?? null;
  const sum = (pick: (row: (typeof rows)[number]) => number) => rows.reduce((total, row) => total + pick(row), 0);
  return c.json({ success: true, data: { rows, summary: {
    agencies: rows.filter((row) => row.status !== 'stopped').length,
    referrals: sum((row) => row.referrals), counting: sum((row) => row.counting),
    nextAmount: sum((row) => (row.nextPayOn === nextPayOn ? row.nextAmount : 0)), nextPayOn,
  } } });
});

opsAgencies.get('/api/ops/agencies/:id', async (c) => {
  const row = await getAgency(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ success: false, error: NOT_FOUND }, 404);
  const [overviews, terms] = await Promise.all([agencyOverviews(c.env.DB, [row.id], new Date()), listAgencyRewardTerms(c.env.DB)]);
  const own = termOf(latestTerm(terms, row.id));
  const standard = termOf(latestTerm(terms, null));
  return c.json({ success: true, data: {
    ...agencyHomeView(c.env, row, overviews.get(row.id)!),
    id: row.id, status: row.state, contactName: row.contact_name, email: row.email, createdAt: row.created_at,
    // 次の月から変わる条件も、変えた直後から見せる。
    rate: rewardRateView(own ?? standard), customRate: own !== null, standardRate: rewardRateView(standard),
  } });
});

// ---------------------------------------------------------------------------
// 追加・情報の変更・招待
// ---------------------------------------------------------------------------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function infoFrom(body: Body) {
  const name = textOf(body.name, 80);
  const contactName = textOf(body.contactName, 60);
  const email = textOf(body.email, 254)?.toLowerCase() ?? null;
  return name && contactName && email && EMAIL.test(email) ? { name, contactName, email } : null;
}

/**
 * 代理店の画面に入る人を決める。
 * 同じメールで店を使っている人は、そのログインをそのまま使う（店の権限は変えない）。
 * 止めた人のログインを、招待で勝手に使えるようにはしない。
 */
async function loginForEmail(c: Context<Env>, input: { email: string; contactName: string }, agencyId?: string): Promise<{ staffId: string; existing: boolean } | null> {
  const db = c.env.DB;
  const withPassword = await getStaffWithPasswordByEmail(db, input.email);
  const active = withPassword ? (withPassword.is_active ? [withPassword] : []) : await getActiveStaffByEmail(db, input.email);
  if (active.length === 1) {
    const used = await getAgencyByStaffId(db, active[0]!.id);
    return used && used.id !== agencyId ? null : { staffId: active[0]!.id, existing: true };
  }
  if (active.length > 1) return null;
  // 前に代理店だけで使っていた、いまはどこにもつながっていないログインは、もう一度使える。
  const { results: stopped } = await db.prepare(`SELECT s.id, s.role_bundle, a.id AS agency_id FROM staff_members s
    LEFT JOIN agencies a ON a.staff_id = s.id WHERE lower(s.email) = lower(?)`).bind(input.email).all<{ id: string; role_bundle: string | null; agency_id: string | null }>();
  if (stopped.length === 1 && stopped[0]!.role_bundle === AGENCY_STAFF_BUNDLE && !stopped[0]!.agency_id) return { staffId: stopped[0]!.id, existing: true };
  if (stopped.length > 0) return null;
  const created = await createStaffMember(db, {
    name: input.contactName, email: input.email, role: 'staff', access_level: 'read_only', is_active: 0, invite_status: 'pending_email',
    // 見られる店が1つも無い人として作る。店・統括・運営のAPIは middleware/auth.ts でも止める。
    account_scope: 'accounts', role_bundle: AGENCY_STAFF_BUNDLE, tenant_id: DEFAULT_TENANT_ID,
  });
  return { staffId: created.id, existing: false };
}
const EMAIL_TAKEN = 'このメールアドレスは使えません。別の代理店か、止めた権限者に使われています';

async function sendInvite(c: Context<Env>, row: { id: string; name: string; contactName: string; email: string; staffId: string }, token: string): Promise<boolean> {
  const staff = await getStaffById(c.env.DB, row.staffId);
  try {
    await sendAgencyInviteMail(c.env, {
      email: row.email, agencyName: row.name, contactName: row.contactName, existingAccount: Boolean(staff?.password_hash),
      // トークンは # の後ろに置き、サーバーのログに残さない。
      acceptUrl: `${adminPublicUrl(c.env)}/agency/invite#${new URLSearchParams({ invite: token })}`,
    });
    return true;
  } catch {
    logger.error('agency.invite_mail_failed');
    return false;
  }
}
async function newInvite() {
  const token = randomToken();
  return { token, tokenHash: await sha256Hex(token), expiresAt: new Date(Date.now() + AGENCY_INVITE_TTL_MS).toISOString() };
}

opsAgencies.post('/api/ops/agencies', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const info = infoFrom(await readBody(c));
  if (!info) return bad(c, '代理店の名前・担当者の名前・メールアドレスを確かめてください', ['name', 'contactName', 'email']);
  if (await getAgencyByEmail(c.env.DB, info.email)) return c.json({ success: false, error: 'このメールアドレスの代理店は、もう追加されています' }, 409);
  const login = await loginForEmail(c, info);
  if (!login) return c.json({ success: false, error: EMAIL_TAKEN }, 409);
  const invite = await newInvite();
  const id = await createAgency(c.env.DB, { ...info, staffId: login.staffId, inviteTokenHash: invite.tokenHash, inviteExpiresAt: invite.expiresAt, createdBy: c.get('staff').id });
  await audit(c, 'agency.create', { agencyId: id, name: info.name });
  const mailSent = await sendInvite(c, { ...info, id, staffId: login.staffId }, invite.token);
  return c.json({ success: true, data: { id, mailSent } }, 201);
});

opsAgencies.patch('/api/ops/agencies/:id', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const row = await getAgency(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ success: false, error: NOT_FOUND }, 404);
  const info = infoFrom(await readBody(c));
  if (!info) return bad(c, '代理店の名前・担当者の名前・メールアドレスを確かめてください', ['name', 'contactName', 'email']);
  let mailSent: boolean | null = null;
  if (info.email !== row.email.toLowerCase()) {
    if (await getAgencyByEmail(c.env.DB, info.email)) return c.json({ success: false, error: 'このメールアドレスの代理店は、もう追加されています' }, 409);
    const login = await loginForEmail(c, info, row.id);
    if (!login) return c.json({ success: false, error: EMAIL_TAKEN }, 409);
    const invite = await newInvite();
    await setAgencyInvite(c.env.DB, row.id, { tokenHash: invite.tokenHash, expiresAt: invite.expiresAt, email: info.email, staffId: login.staffId });
    // 代理店だけの人のログインは、もう使わないので止める。店も使っている人のログインには触らない。
    const before = row.staff_id ? await getStaffById(c.env.DB, row.staff_id) : null;
    if (before?.role_bundle === AGENCY_STAFF_BUNDLE && before.id !== login.staffId) {
      await updateStaffMember(c.env.DB, before.id, { is_active: 0 });
    }
    mailSent = await sendInvite(c, { ...info, id: row.id, staffId: login.staffId }, invite.token);
  }
  await updateAgencyInfo(c.env.DB, row.id, info);
  await audit(c, 'agency.update', { agencyId: row.id, name: info.name, emailChanged: mailSent !== null });
  return c.json({ success: true, data: { id: row.id, mailSent } });
});

opsAgencies.post('/api/ops/agencies/:id/resend-invite', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const row = await getAgency(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ success: false, error: NOT_FOUND }, 404);
  if (row.state !== 'invited') return c.json({ success: false, error: 'この代理店は、もう画面に入れます' }, 409);
  const staff = row.staff_id ? await getStaffById(c.env.DB, row.staff_id) : null;
  if (staff && !staff.is_active && staff.role_bundle !== AGENCY_STAFF_BUNDLE) {
    return c.json({ success: false, error: 'この人のログインは、お店の側で止められています。「代理店の情報」の［変更］で、別のメールアドレスにしてください' }, 409);
  }
  if (staff && staff.email?.toLowerCase() !== row.email.toLowerCase()) {
    return c.json({ success: false, error: 'この人のログインのメールアドレスが変わっています。「代理店の情報」の［変更］で、いまのメールアドレスにしてください' }, 409);
  }
  // 店の解約などでログインが消えていたら、作り直す。
  const staffId = staff?.id ?? (await loginForEmail(c, { email: row.email, contactName: row.contact_name }, row.id))?.staffId;
  if (!staffId) return c.json({ success: false, error: EMAIL_TAKEN }, 409);
  const invite = await newInvite();
  await setAgencyInvite(c.env.DB, row.id, { tokenHash: invite.tokenHash, expiresAt: invite.expiresAt, email: row.email, staffId });
  const mailSent = await sendInvite(c, { id: row.id, name: row.name, contactName: row.contact_name, email: row.email, staffId }, invite.token);
  if (!mailSent) return c.json({ success: false, error: '招待メールを送れませんでした。時間をおいて、もう一度お試しください' }, 502);
  await audit(c, 'agency.invite', { agencyId: row.id, name: row.name });
  return c.json({ success: true, data: { mailSent } });
});

// ---------------------------------------------------------------------------
// 停止・リンク・条件・支払い
// ---------------------------------------------------------------------------

opsAgencies.put('/api/ops/agencies/:id/status', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const { status } = await readBody(c);
  if (status !== 'active' && status !== 'stopped') return bad(c, '利用できない状態です', ['status']);
  const row = await getAgency(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ success: false, error: NOT_FOUND }, 404);
  await setAgencyStatus(c.env.DB, row.id, status);
  await audit(c, status === 'stopped' ? 'agency.stop' : 'agency.resume', { agencyId: row.id, name: row.name });
  return c.json({ success: true, data: { status } });
});

opsAgencies.post('/api/ops/agencies/:id/link', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const row = await getAgency(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ success: false, error: NOT_FOUND }, 404);
  if (row.status !== 'active') return c.json({ success: false, error: '停止中の代理店のリンクは作り直せません' }, 409);
  const link = agencyLink(c.env, await renewAgencyLink(c.env.DB, row.id));
  await audit(c, 'agency.link.renew', { agencyId: row.id, name: row.name });
  return c.json({ success: true, data: { link } });
});

opsAgencies.put('/api/ops/agencies/:id/reward', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const row = await getAgency(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ success: false, error: NOT_FOUND }, 404);
  const body = await readBody(c);
  const term = body.useStandard === true ? null : rewardTermFrom(body);
  if (!term && body.useStandard !== true) return bad(c, '報酬の割合と期間を確かめてください', ['percent', 'base', 'months']);
  const reason = textOf(body.reason, 200);
  if (!reason) return bad(c, '変える理由を入力してください', ['reason']);
  const staff = c.get('staff');
  const effectiveMonth = await addAgencyRewardTerm(c.env.DB, { agencyId: row.id, term, reason, staffId: staff.id, staffName: staff.name, now: new Date() });
  // はじめて割合を決めた時は、今月の入金がすぐ数字に出る。
  await syncAgencyRewards(c.env.DB, new Date());
  await audit(c, 'agency.reward.change', { agencyId: row.id, name: row.name, useStandard: !term, ...(term ? rewardRateView(term) : {}), effectiveMonth }, { reason });
  return c.json({ success: true, data: { effectiveMonth } });
});

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** 実在する日付で、今日（日本時間）まで。 */
function paidDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const at = new Date(`${value}T00:00:00+09:00`);
  return !Number.isNaN(at.getTime()) && jstDate(at) === value && value <= jstDate() ? value : null;
}

opsAgencies.post('/api/ops/agencies/:id/payouts', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const row = await getAgency(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ success: false, error: NOT_FOUND }, 404);
  const body = await readBody(c);
  const month = typeof body.month === 'string' && MONTH.test(body.month) ? body.month : null;
  if (!month) return bad(c, '月を確かめてください', ['month']);
  const paidOn = paidDate(body.paidOn);
  if (!paidOn) return bad(c, '振り込んだ日を確かめてください。先の日付は入れられません', ['paidOn']);
  const reward = (await agencyOverviews(c.env.DB, [row.id], new Date())).get(row.id)!.months.find((item) => item.month === month);
  if (!reward || reward.status !== 'fixed' || reward.reward <= 0) return c.json({ success: false, error: 'この月は、支払い済みにできません。読み直してください' }, 409);
  // 画面で見た額と、いまの額が違う時は記録しない。
  if (body.amount !== reward.reward) return c.json({ success: false, error: '金額が変わりました。読み直してください' }, 409);
  if (!await recordAgencyPayout(c.env.DB, { agencyId: row.id, month, amountYen: reward.reward, paidOn, staffId: c.get('staff').id })) {
    return c.json({ success: false, error: 'この月は、もう支払い済みです' }, 409);
  }
  await audit(c, 'agency.payout.record', { agencyId: row.id, name: row.name, month, amountYen: reward.reward, paidOn });
  return c.json({ success: true, data: { month } }, 201);
});

opsAgencies.post('/api/ops/agencies/:id/payouts/:month/cancel', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const row = await getAgency(c.env.DB, c.req.param('id'));
  if (!row) return c.json({ success: false, error: NOT_FOUND }, 404);
  const reason = textOf((await readBody(c)).reason, 200);
  if (!reason) return bad(c, '取り消す理由を入力してください', ['reason']);
  const month = c.req.param('month');
  if (!await cancelAgencyPayout(c.env.DB, { agencyId: row.id, month, reason, staffId: c.get('staff').id })) {
    return c.json({ success: false, error: '支払いの記録が見つかりません。読み直してください' }, 409);
  }
  await audit(c, 'agency.payout.cancel', { agencyId: row.id, name: row.name, month }, { reason });
  return c.json({ success: true, data: { month } });
});

// ---------------------------------------------------------------------------
// 契約先の代理店を付け替える
// ---------------------------------------------------------------------------

opsAgencies.put('/api/ops/tenants/:id/agency', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const db = c.env.DB;
  const tenant = await db.prepare('SELECT id, name FROM tenants WHERE id = ?').bind(c.req.param('id')).first<{ id: string; name: string }>();
  if (!tenant) return c.json({ success: false, error: '契約先が見つかりません' }, 404);
  const body = await readBody(c);
  const agencyId = body.agencyId === null ? null : textOf(body.agencyId, 100);
  if (body.agencyId !== null && !agencyId) return bad(c, '代理店を選んでください', ['agencyId']);
  const reason = textOf(body.reason, 200);
  if (!reason) return bad(c, '変える理由を入力してください', ['reason']);
  if (agencyId && body.told !== true) return bad(c, '代理店に伝わる内容を、お店に話してから付けてください', ['told']);
  const next = agencyId ? await getAgency(db, agencyId) : null;
  if (agencyId && (!next || next.status !== 'active')) return c.json({ success: false, error: 'この代理店は選べません。読み直してください' }, 409);
  const before = await getTenantAgency(db, tenant.id);
  if ((before?.id ?? null) === agencyId) return c.json({ success: false, error: 'もうこの代理店になっています' }, 409);
  const effectiveMonth = await assignTenantAgency(db, { tenantId: tenant.id, agencyId, reason, staffId: c.get('staff').id, now: new Date() });
  await audit(c, 'agency.assign', { from: before?.name ?? null, to: next?.name ?? null, effectiveMonth }, { reason, tenantId: tenant.id, tenantName: tenant.name });
  return c.json({ success: true, data: { effectiveMonth } });
});
