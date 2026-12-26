import type { AccountEmailConnection, AccountEmailProvider } from '@line-crm/shared';
import { Hono, type Context } from 'hono';
import type { Env } from '../worker-env.js';
import { requirePermission, requireRole, denyReadOnly } from '../middleware/role-guard.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { inputJsonBoundary, validatedInputBody } from '../lib/input-errors.js';
import { fail } from '../lib/fail.js';
import { verificationSubject } from '../services/account-email-inbound.js';
import { accountEmailPrefix, adoptConversations, hashMail, readLoginInput, saveStoreLogin, verifyStoreLogin, type LoginFailure } from '../features/store-mail/index.js';
import { bumpAuthThrottle } from '@line-crm/db';
import { sendPlainMail } from '../services/plain-mail.js';
import { accountEmailInbox, denyImpersonation } from './account-email-inbox.js';

export const accountEmail = new Hono<Env>();
/** 5分ごとに読みに行くので、これだけ読めていなければ、相手の都合で止まっている。 */
const UNREACHABLE_MS = 3600_000;
type Connection = {
  id: string;
  address: string;
  mailbox: string;
  status: 'setup' | 'pending' | 'connected' | 'revoked';
  forwarding_confirmation: string | null;
  checked_at: string | null;
  challenge_sent: number | null;
  awaiting: number;
  automated_at: number | null;
  provider: AccountEmailProvider | null;
  failed_at: string | null;
  account_name: string;
};
async function connectionResponse(c: Context<Env>, accountId: string) {
  const row = await c.env.DB.prepare(
    `SELECT c.id,c.address,c.mailbox,c.status,c.forwarding_confirmation,c.checked_at,c.challenge_sent,c.challenge_hash IS NOT NULL AS awaiting,c.automated_at,
      l.provider,l.failed_at,(SELECT name FROM line_accounts WHERE id=c.account_id) AS account_name
    FROM account_email_connections c LEFT JOIN account_email_logins l ON l.connection_id=c.id WHERE c.account_id=? ORDER BY c.status='revoked', c.created_at DESC LIMIT 1`,
  )
    .bind(accountId)
    .first<Connection>();
  const staff = c.get('staff');
  const manage =
    (staff.role === 'admin' || staff.role === 'owner' || staff.hqRole === 'operator') && !staff.readOnly && row?.status !== 'revoked';
  let issue: AccountEmailConnection['issue'] = null;
  const login = row?.status !== 'revoked' && !!row?.provider;
  if (login) issue = row?.failed_at ? 'login_failed' : row?.checked_at && Date.now() - Date.parse(row.checked_at) > UNREACHABLE_MS ? 'unreachable' : null;
  else if (row && row.status !== 'revoked') {
    const elapsed = Date.now() - (row.challenge_sent ?? Date.now());
    if (row.awaiting && elapsed >= 3600_000) issue = 'verification_expired';
    else if (row.awaiting && elapsed >= 300_000) issue = 'confirmation_delayed';
    else if (row.automated_at && Date.now() - row.automated_at < 3600_000) issue = 'automated_mail';
  }
  const response: AccountEmailConnection = {
      issue, checkedAt: row?.checked_at ?? null, connectionId: row && row.status !== 'revoked' ? row.id : null,
      status: row?.status ?? 'disconnected', address: manage && !login ? (row?.address ?? null) : null,
      method: !row || row.status === 'revoked' ? null : login ? 'login' : 'forward', provider: login ? row!.provider : null,
      replyFromName: login ? row!.account_name : null,
      mailbox: manage ? (row?.mailbox ?? null) : null,
      forwardingConfirmation: manage ? (row?.forwarding_confirmation ?? null) : null, canReply: login && !row?.failed_at,
  };
  c.header('Cache-Control', 'private, no-store');
  return c.json({
    success: true,
    data: response,
  });
}
accountEmail.use('*', requireRole('owner', 'admin', 'staff'), async (c, next) => {
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  if (!scope.accounts.some(account => account.id === c.req.param('accountId') && account.is_active === 1 && !account.archived_at))
    return fail(c, 404, '店舗が見つかりません');
  c.header('Cache-Control', 'private, no-store');
  return next();
});
accountEmail.get('/connection', async (c) => connectionResponse(c, c.req.param('accountId')!));
accountEmail.post(
  '/connection',
  requireRole('owner', 'admin'),
  denyReadOnly(),
  denyImpersonation,
  inputJsonBoundary({ mailbox: ['string'] }, { maxBytes: 2048 }),
  async (c) => {
    const account = c.req.param('accountId')!;
    const domain = c.env.ACCOUNT_EMAIL_DOMAIN?.trim().toLowerCase();
    if (!domain || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(domain))
      return fail(c, 503, '受信用ドメインの準備が必要です');
    const reservedDomains = [c.env.RESTAURANT_INTAKE_DOMAIN, ...[c.env.SUPPORT_INBOUND_EMAIL, c.env.CONTACT_EMAIL].map(address => address?.split('@')[1])].map(value => value?.trim().toLowerCase());
    if (reservedDomains.includes(domain)) return fail(c, 503, '予約・共通メールとは別の受信ドメインが必要です');
    const input = validatedInputBody(c) as { mailbox?: string };
    const mailbox = input.mailbox?.trim().toLowerCase();
    if (
      !mailbox ||
      mailbox.length > 254 ||
      !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(mailbox) ||
      mailbox.endsWith('@' + domain) ||
      [c.env.CONTACT_EMAIL, c.env.SUPPORT_INBOUND_EMAIL].some(address => mailbox === address?.trim().toLowerCase()) ||
      (!!c.env.RESTAURANT_INTAKE_DOMAIN && mailbox.endsWith('@' + c.env.RESTAURANT_INTAKE_DOMAIN.trim().toLowerCase()))
    )
      return fail(c, 400, 'お店のメールアドレスを確認してください');
    const address = accountEmailPrefix + crypto.randomUUID().replaceAll('-', '') + '@' + domain;
    const id = crypto.randomUUID();
    const [result] = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO account_email_connections(id,account_id,address,mailbox,status,created_at)
    VALUES(?,?,?,?,'setup',?) ON CONFLICT(account_id) WHERE status <> 'revoked' DO NOTHING`,
      ).bind(id, account, address, mailbox, new Date().toISOString()),
      ...adoptConversations(c.env.DB, account, id, mailbox),
    ]);
    if (!result?.meta.changes) return fail(c, 409, '接続を解除してから再発行してください');
    return connectionResponse(c, account);
  },
);
const LOGIN_FAILURES: Record<LoginFailure, string> = {
  LOGIN_REFUSED: 'お店のメールに入れませんでした。アドレスとパスワードを確認してください',
  SERVER_UNKNOWN: 'メールのサーバーが見つかりませんでした。サーバー名を入れてください',
  SEND_REFUSED: '送信の設定を断られました。送信サーバーの名前を確認してください',
  GOOGLE_HOSTED: 'Google のメールです。Gmail を選んでください',
  MICROSOFT_HOSTED: 'Microsoft のメールです。Outlook を選んでください',
};
accountEmail.post('/connection/login', requireRole('owner', 'admin'), denyReadOnly(), denyImpersonation,
  inputJsonBoundary({ provider: ['string'], address: ['string'], password: ['string'], imapHost: ['string'], smtpHost: ['string'] }, { maxBytes: 4096 }),
  async (c) => {
    const account = c.req.param('accountId')!;
    if (!c.env.LINE_CREDENTIAL_ENCRYPTION_KEY) return fail(c, 503, 'メールをつなぐ準備がまだできていません');
    const input = readLoginInput(validatedInputBody(c) as Record<string, string | undefined>);
    if (typeof input === 'string') return fail(c, 400, input);
    // 他人のメールのパスワードを当てる道具にさせない。お店・人・相手のアドレスごとに回数を限る。
    for (const [scope, id, max] of [['account', account, 20], ['staff', c.get('staff').id, 20], ['mailbox', await hashMail(input.address), 10]] as const) {
      if (await bumpAuthThrottle(c.env.DB, `sensitive:store-mail-${scope}:${id}`, 3600_000) > max) {
        return c.json({ success: false, code: 'rate_limited', error: '何度も試したため、しばらくつなげません。時間をおいてお試しください' }, 429);
      }
    }
    const verified = await verifyStoreLogin(input);
    if (typeof verified === 'string') return c.json({ success: false, code: verified, error: LOGIN_FAILURES[verified] }, 422);
    const saved = await saveStoreLogin(c.env.DB, account, input, verified, c.env.LINE_CREDENTIAL_ENCRYPTION_KEY);
    if (saved === 'changed') return fail(c, 409, 'つないでいるメールが変わりました。読み直してください');
    return connectionResponse(c, account);
  });
accountEmail.delete('/connection', requireRole('owner', 'admin'), denyReadOnly(), denyImpersonation, async (c) => {
  const account = c.req.param('accountId')!;
  const expected = c.req.header('If-Match')?.replace(/^"|"$/g, '');
  if (!expected) return fail(c, 428, '解除する接続を読み直してください');
  const result = await c.env.DB.prepare(
    `UPDATE account_email_connections SET status='revoked',restorable=1,challenge_hash=NULL,forwarding_confirmation=NULL
    WHERE account_id=? AND id=? AND status <> 'revoked'`,
  )
    .bind(account, expected)
    .run();
  if (!result.meta.changes) return fail(c, 409, '接続が変更されました。読み直してください');
  return connectionResponse(c, account);
});
accountEmail.post(
  '/connection/verify',
  requireRole('owner', 'admin'),
  denyReadOnly(),
  denyImpersonation,
  inputJsonBoundary(),
  async (c) => {
    const account = c.req.param('accountId')!;
    const now = Date.now();
    const proof = crypto.randomUUID();
    const hash = await hashMail(proof);
    const row = await c.env.DB.prepare(
      `UPDATE account_email_connections SET status=CASE WHEN status='connected' THEN status ELSE 'pending' END,challenge_hash=?,challenge_sent=?
    WHERE account_id=? AND status IN ('setup','pending','connected') AND (challenge_sent IS NULL OR challenge_sent <= ?)
      AND NOT EXISTS (SELECT 1 FROM account_email_connections recent WHERE recent.challenge_sent>? AND
        (recent.account_id=account_email_connections.account_id OR recent.mailbox=account_email_connections.mailbox))
    RETURNING id,mailbox`,
    )
      .bind(hash, now, account, now - 60_000, now - 60_000)
      .first<{ id: string; mailbox: string }>();
    if (!row) return fail(c, 409, '設定中の接続を確認し、再送は1分後にお試しください');
    try {
      await sendPlainMail(c.env, {
        to: row.mailbox,
        subject: verificationSubject,
        body:
          'お店のメールから musubo に転送できることを確認します。有効期限は1時間です。\n\nmusubo-verify=' +
          proof,
      });
    } catch {
      await c.env.DB.prepare(
        `UPDATE account_email_connections SET status=CASE WHEN status='connected' THEN status ELSE 'setup' END,challenge_hash=NULL
      WHERE id=? AND status IN ('pending','connected') AND challenge_hash=?`,
      )
        .bind(row.id, hash)
        .run();
      return fail(c, 503, '確認メールを送れませんでした');
    }
    return connectionResponse(c, account);
  },
);
accountEmail.use('*', requirePermission('/chats'));
accountEmail.route('/', accountEmailInbox);
