import { Hono, type Context } from 'hono';
import { recordPlatformAudit, type PlatformAuditAction } from '@line-crm/db';
import {
  addNotifyEmail, checkNewNotifyEmail, checkResend, confirmNotifyEmail, findByToken, listNotifyEmails, NotifyEmailError, removeNotifyEmail, renewNotifyEmail, sendConfirmMail,
} from '../features/ops-notify/index.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { sensitiveStepUpSatisfied, stepUpRequiredResponse } from '../lib/step-up.js';
import { sha256Hex } from '../middleware/auth.js';
import { requirePlatformAdmin, requirePlatformAdminWrite } from '../middleware/platform-admin.js';
import { clientIp } from '../services/admin-session.js';
import type { Env } from '../worker-env.js';

/** 運営に届くメールの宛先。足した人が、届いたメールで受け取ると答えるまでは送らない。 */
export const opsNotifyEmails = new Hono<Env>();
opsNotifyEmails.use('/api/ops/notify-emails', requirePlatformAdmin());
opsNotifyEmails.use('/api/ops/notify-emails/*', requirePlatformAdmin());

const REFUSAL: Record<NotifyEmailError['code'], [text: string, status: 400 | 404 | 409 | 429]> = {
  DUPLICATE: ['このアドレスは、もう入っています', 409],
  INTAKE: ['お問い合わせを受け付けるアドレスなので、宛先にはできません', 409],
  FULL: ['10件まで追加できます。新しく追加するには、どれかを外してください', 409],
  MISSING: ['この宛先は、もうありません。画面を読み直してください', 404],
  LAST: ['ほかに届く宛先が無いので外せません。先に、別の宛先を追加してください', 409],
  TOO_SOON: ['送ったばかりです。1分ほどおいて、もう一度お試しください', 429],
  CONFLICT: ['ほかの人が同時に変えています。もう一度お試しください', 409],
};
opsNotifyEmails.onError((error, c) => {
  if (!(error instanceof NotifyEmailError)) throw error;
  const [text, status] = REFUSAL[error.code];
  return c.json({ success: false, error: text, code: error.code }, status);
});

/** 監査ログには、だれの物かの見当がつく所までを残す。 */
const masked = (email: string): string => email.replace(/^(.)[^@]*(?=@)/, '$1***');
const audit = (c: Context<Env>, action: PlatformAuditAction, email: string) => recordPlatformAudit(c.env.DB, {
  staffId: c.get('staff').id, staffName: c.get('staff').name, action, detail: { email: masked(email) }, ip: clientIp(c), visibleToTenant: false,
});
const readEmail = async (c: Context<Env>): Promise<string | null> => {
  const body = await c.req.json<{ email?: unknown }>().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  return email.length <= 254 && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;".]+$/.test(email) ? email : null;
};
const badEmail = (c: Context<Env>) => inputError(c, { success: false, error: 'メールアドレスを正しく入力してください' }, 400, ['email']);

/** 確認のメールを送る。送れなければ、一覧には入れない。 */
async function invite(c: Context<Env>, email: string): Promise<{ tokenHash: string } | null> {
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const base = c.env.ADMIN_PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (!base) return null;
  try {
    await sendConfirmMail(c.env, { email, staffName: c.get('staff').name, url: `${base}/ops/notify-confirm#token=${token}` });
  } catch { return null; }
  return { tokenHash: await sha256Hex(token) };
}
const notSent = (c: Context<Env>) => c.json({ success: false, error: '確認のメールを送れませんでした', code: 'MAIL_FAILED' }, 502);

opsNotifyEmails.get('/api/ops/notify-emails', async (c) => c.json({ success: true, data: await listNotifyEmails(c.env) }));

opsNotifyEmails.post('/api/ops/notify-emails', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const email = await readEmail(c);
  if (!email) return badEmail(c);
  await checkNewNotifyEmail(c.env, email);
  if (!await sensitiveStepUpSatisfied(c, 'ops_notify_email.add')) return stepUpRequiredResponse(c, '宛先の追加には本人確認が必要です');
  const invited = await invite(c, email);
  if (!invited) return notSent(c);
  const data = await addNotifyEmail(c.env, { email, ...invited, staffId: c.get('staff').id, now: Date.now() });
  await audit(c, 'notify_email.add', email);
  return c.json({ success: true, data }, 201);
});

opsNotifyEmails.post('/api/ops/notify-emails/resend', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const asked = await readEmail(c);
  if (!asked) return badEmail(c);
  const email = await checkResend(c.env, asked, Date.now());
  const invited = await invite(c, email);
  if (!invited) return notSent(c);
  return c.json({ success: true, data: await renewNotifyEmail(c.env, { email, ...invited, staffId: c.get('staff').id, now: Date.now() }) });
});

opsNotifyEmails.post('/api/ops/notify-emails/remove', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const email = await readEmail(c);
  if (!email) return badEmail(c);
  const data = await removeNotifyEmail(c.env, email, c.get('staff').id);
  await audit(c, 'notify_email.remove', email);
  return c.json({ success: true, data });
});

const readToken = async (c: Context<Env>): Promise<string> => {
  const body = await c.req.json<{ token?: unknown }>().catch(() => null);
  return typeof body?.token === 'string' && /^[0-9a-f]{64}$/.test(body.token) ? sha256Hex(body.token) : '';
};
const expired = (c: Context<Env>) => c.json({ success: false, error: 'このメールは、もう使えません' }, 404);

/** メールの［受け取る］で開く画面の口。ログインは無く、メールの合言葉だけで守る。開いただけでは何も変えない。 */
opsNotifyEmails.post('/api/auth/ops-notify-email/check', inputJsonBoundary(), async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const tokenHash = await readToken(c);
  const found = tokenHash ? await findByToken(c.env, tokenHash, Date.now()) : null;
  return found ? c.json({ success: true, data: found }) : expired(c);
});

opsNotifyEmails.post('/api/auth/ops-notify-email/accept', inputJsonBoundary(), async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const tokenHash = await readToken(c);
  if (!tokenHash) return expired(c);
  const { email, first } = await confirmNotifyEmail(c.env, tokenHash, Date.now()).catch((error: unknown) => {
    if (error instanceof NotifyEmailError && error.code === 'MISSING') return { email: null, first: false };
    throw error;
  });
  if (!email) return expired(c);
  if (first) {
    await recordPlatformAudit(c.env.DB, { staffId: 'notify-email', staffName: 'メールの受け取り手', action: 'notify_email.confirm', detail: { email: masked(email) }, ip: clientIp(c), visibleToTenant: false });
  }
  return c.json({ success: true, data: null });
});
