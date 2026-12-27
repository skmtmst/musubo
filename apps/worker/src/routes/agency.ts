import { Hono, type Context } from 'hono';
import {
  acceptAgencyInvite, agencyOverviews, bumpAuthThrottle, getAgencyByInvite, getAgencyByLinkCode, getStaffById,
  toJstString, updateStaffMember, type AgencyWithState,
} from '@line-crm/db';
import { AGENCY_STAFF_BUNDLE } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { resolveAdminAuthConfig } from '../middleware/admin-auth-config.js';
import { requireAgency } from '../middleware/agency.js';
import { sha256Hex } from '../middleware/auth.js';
import { clientIp } from '../services/admin-session.js';
import { agencyHomeView } from '../services/agency-view.js';
import { loginMfaChallenge, mfaAudit } from '../services/login-mfa.js';
import { hashPassword, validatePasswordPolicy } from '../services/password-hash.js';

/** 代理店の画面・招待の受け付け・登録リンクの確認。運営側の口は routes/ops-agencies.ts。 */
export const agency = new Hono<Env>();

const NAME_MAX = 60;
const LINK_LOOKUPS_PER_HOUR = 60;

// ---------------------------------------------------------------------------
// 登録リンク（ログイン前）
// ---------------------------------------------------------------------------

agency.get('/api/auth/register/agency', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const code = c.req.query('code') ?? '';
  const missing = () => c.json({ success: false, error: 'このリンクは使えません' }, 404);
  if (!/^\d{10}$/.test(code)) return missing();
  // 数字を順に試して代理店の名前を集められないよう、回数を限る。
  const attempts = await bumpAuthThrottle(c.env.DB, `agency-link:${await sha256Hex(clientIp(c) ?? 'unknown')}`, 60 * 60 * 1000);
  if (attempts > LINK_LOOKUPS_PER_HOUR) return c.json({ success: false, error: 'しばらく待ってからもう一度お試しください' }, 429);
  const found = await getAgencyByLinkCode(c.env.DB, code);
  return found ? c.json({ success: true, data: { name: found.name } }) : missing();
});

// ---------------------------------------------------------------------------
// 招待（ログイン前。メールの URL のトークンだけで守る）
// ---------------------------------------------------------------------------

type InviteState = 'valid' | 'invalid' | 'expired' | 'used';
const STATE_MESSAGE: Record<Exclude<InviteState, 'valid'>, string> = {
  invalid: 'この招待は見つかりません。musubo の担当者に確認してください',
  expired: '招待の期限が切れています。musubo の担当者に、招待の送り直しを頼んでください',
  used: 'この招待はすでに使われています。ログインしてください',
};

async function loadInvite(c: Context<Env>, token: string) {
  const none = { state: 'invalid' as InviteState, row: null, staff: null };
  if (!token || token.length > 512) return none;
  const row = await getAgencyByInvite(c.env.DB, await sha256Hex(token));
  if (!row?.staff_id) return none;
  if (row.invite_accepted_at) return { ...none, state: 'used' as InviteState };
  if (!row.invite_expires_at || Date.parse(row.invite_expires_at) < Date.now()) return { ...none, state: 'expired' as InviteState };
  const staff = await getStaffById(c.env.DB, row.staff_id);
  // 店が止めた人のログインを、代理店の招待で戻さない。
  if (!staff || (!staff.is_active && staff.role_bundle !== AGENCY_STAFF_BUNDLE)) return none;
  // 招待の後にログインのメールが変わっていたら、前のメールに届いた招待は使えない。
  if (staff.email?.toLowerCase() !== row.email.toLowerCase()) return none;
  return { state: 'valid' as InviteState, row, staff };
}

function refuseInvite(c: Context<Env>, state: Exclude<InviteState, 'valid'>) {
  return inputError(c, { success: false, error: STATE_MESSAGE[state], code: state }, state === 'invalid' ? 404 : 410, []);
}

agency.get('/api/auth/agency-invite/check', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const { state, row, staff } = await loadInvite(c, (c.req.query('token') ?? '').trim());
  if (state !== 'valid' || !row || !staff) return refuseInvite(c, state as Exclude<InviteState, 'valid'>);
  return c.json({ success: true, data: { email: row.email, name: staff.password_hash ? staff.name : row.contact_name, needsPassword: !staff.password_hash } });
});

agency.post('/api/auth/agency-invite/accept', inputJsonBoundary(), async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const config = resolveAdminAuthConfig(c.env, { requestOrigin: new URL(c.req.url).origin });
  if (config.misconfigured) throw new Error('ADMIN_AUTH_MISCONFIGURED');
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const { state, row, staff } = await loadInvite(c, token);
  if (state !== 'valid' || !row || !staff) return refuseInvite(c, state as Exclude<InviteState, 'valid'>);

  const now = toJstString(new Date());
  const updates: Record<string, unknown> = { email_verified_at: now };
  if (staff.role_bundle === AGENCY_STAFF_BUNDLE) Object.assign(updates, { is_active: 1, invite_status: 'active' });
  if (!staff.password_hash) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const errors: Record<string, string> = {};
    if (!name) errors.name = 'お名前を入力してください';
    else if (name.length > NAME_MAX) errors.name = `お名前は${NAME_MAX}文字以内で入力してください`;
    const passwordError = validatePasswordPolicy(password);
    if (passwordError) errors.password = passwordError;
    if (Object.keys(errors).length) return inputError(c, { success: false, error: Object.values(errors)[0], errors }, 400, []);
    Object.assign(updates, { name, password_hash: await hashPassword(password), password_updated_at: now });
  }
  // 二重送信で2回進めないよう、先に招待を使用済みにする。
  if (!(await acceptAgencyInvite(c.env.DB, row.id, await sha256Hex(token)))) return refuseInvite(c, 'used');
  const updated = await updateStaffMember(c.env.DB, staff.id, updates);
  if (!updated) throw new Error('AGENCY_INVITE_LOGIN_MISSING');
  const challenge = await loginMfaChallenge(c, updated, false, true);
  await mfaAudit(c, staff.id, 'auth.invite.accept', 'success');
  return c.json({ success: true, data: { next: 'two-factor-setup', ...challenge } });
});

// ---------------------------------------------------------------------------
// 代理店の画面
// ---------------------------------------------------------------------------

agency.use('/api/agency/*', requireAgency());

agency.get('/api/agency/me', (c) => {
  const staff = c.get('staff');
  return c.json({ success: true, data: { id: staff.id, name: staff.name, totpEnabled: true, readOnly: true } });
});

agency.get('/api/agency/home', async (c) => {
  const row = c.get('agency') as AgencyWithState;
  const overview = (await agencyOverviews(c.env.DB, [row.id], new Date())).get(row.id)!;
  return c.json({ success: true, data: agencyHomeView(c.env, row, overview) });
});
