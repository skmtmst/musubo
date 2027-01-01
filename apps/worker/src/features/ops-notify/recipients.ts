import { getPlatformSetting, jstNow } from '@line-crm/db';
import type { WorkerBindings } from '../../worker-bindings.js';

/** 運営に届くメールの宛先。最初の1か所は設定の名前から、足した物は platform_settings から読む。 */
export const NOTIFY_EMAILS_KEY = 'ops_notify_emails';
export const NOTIFY_EMAILS_MAX = 10;
export const CONFIRM_TTL_MS = 7 * 86_400_000;

interface Item { email: string; confirmed: boolean; tokenHash: string; expiresAt: string; sentAt: string }
interface Saved { initial: boolean; items: Item[] }
export interface NotifyEmail { email: string; state: 'on' | 'waiting' }
type Env = Pick<WorkerBindings, 'DB' | 'SUPPORT_NOTIFY_EMAIL' | 'CONTACT_EMAIL' | 'INQUIRY_EMAIL'>;

export class NotifyEmailError extends Error {
  constructor(public code: 'DUPLICATE' | 'FULL' | 'MISSING' | 'LAST' | 'TOO_SOON' | 'CONFLICT' | 'INTAKE') { super(code); }
}

export const sameEmail = (left: string, right: string): boolean => left.trim().toLowerCase() === right.trim().toLowerCase();
const initialOf = (env: Env): string | null => (env.SUPPORT_NOTIFY_EMAIL || env.CONTACT_EMAIL || '').trim() || null;

function parse(raw: string | null): Saved {
  if (!raw) return { initial: true, items: [] };
  const value = JSON.parse(raw) as Partial<Saved>;
  return { initial: value.initial !== false, items: Array.isArray(value.items) ? value.items : [] };
}

/** 画面に出す一覧。届く宛先が1件も無くなる形なら、最初の1か所を戻す。 */
function listOf(env: Env, saved: Saved): NotifyEmail[] {
  const first = initialOf(env);
  const items = saved.items.map((item): NotifyEmail => ({ email: item.email, state: item.confirmed ? 'on' : 'waiting' }));
  const showFirst = first && !items.some((item) => item.state === 'on' && sameEmail(item.email, first)) && (saved.initial || !items.some((item) => item.state === 'on'));
  return showFirst ? [{ email: first, state: 'on' }, ...items.filter((item) => !sameEmail(item.email, first))] : items;
}

export const listNotifyEmails = async (env: Env): Promise<NotifyEmail[]> => listOf(env, parse(await getPlatformSetting(env.DB, NOTIFY_EMAILS_KEY)));

/** 送る先。一覧が読めない時も、最初の1か所には必ず送る。 */
export async function notifyRecipients(env: Env): Promise<string[]> {
  const first = initialOf(env);
  try {
    return (await listNotifyEmails(env)).filter((item) => item.state === 'on').map((item) => item.email);
  } catch { return first ? [first] : []; }
}

/** 前の値と比べて書く。ほかの人が同時に変えていたら、読み直してやり直す。 */
async function change(env: Env, staffId: string, apply: (saved: Saved, list: NotifyEmail[]) => Saved): Promise<NotifyEmail[]> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const raw = await getPlatformSetting(env.DB, NOTIFY_EMAILS_KEY);
    const saved = parse(raw);
    const next = apply(saved, listOf(env, saved));
    const value = JSON.stringify(next);
    const written = raw === null
      ? await env.DB.prepare('INSERT OR IGNORE INTO platform_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)').bind(NOTIFY_EMAILS_KEY, value, staffId, jstNow()).run()
      : await env.DB.prepare('UPDATE platform_settings SET value = ?, updated_by = ?, updated_at = ? WHERE key = ? AND value = ?').bind(value, staffId, jstNow(), NOTIFY_EMAILS_KEY, raw).run();
    if (written.meta.changes === 1 || value === raw) return listOf(env, next);
  }
  throw new NotifyEmailError('CONFLICT');
}

/** 足せるかだけを見る。確認のメールを送る前に使う。 */
export async function checkNewNotifyEmail(env: Env, email: string): Promise<void> {
  // お問い合わせの受付へ知らせを送ると、その知らせがまた新しいお問い合わせになる。
  if (sameEmail(email, env.INQUIRY_EMAIL?.trim() ?? '')) throw new NotifyEmailError('INTAKE');
  const list = await listNotifyEmails(env);
  if (list.some((item) => sameEmail(item.email, email))) throw new NotifyEmailError('DUPLICATE');
  if (list.length >= NOTIFY_EMAILS_MAX) throw new NotifyEmailError('FULL');
}

export const addNotifyEmail = (env: Env, input: { email: string; tokenHash: string; staffId: string; now: number }): Promise<NotifyEmail[]> =>
  change(env, input.staffId, (saved, list) => {
    if (list.some((item) => sameEmail(item.email, input.email))) throw new NotifyEmailError('DUPLICATE');
    if (list.length >= NOTIFY_EMAILS_MAX) throw new NotifyEmailError('FULL');
    // 画面に出ていない古い行（最初の1か所と同じアドレス）は、ここで置き換える。
    return { ...saved, items: [...saved.items.filter((item) => !sameEmail(item.email, input.email)), waiting(input)] };
  });
const waiting = (input: { email: string; tokenHash: string; now: number }): Item => ({
  email: input.email, confirmed: false, tokenHash: input.tokenHash, expiresAt: new Date(input.now + CONFIRM_TTL_MS).toISOString(), sentAt: new Date(input.now).toISOString(),
});

/** もう一度送れる人か。続けて押した時に、同じ人へ何通も届かないよう1分あける。 */
export async function checkResend(env: Env, email: string, now: number): Promise<string> {
  const item = parse(await getPlatformSetting(env.DB, NOTIFY_EMAILS_KEY)).items.find((row) => !row.confirmed && sameEmail(row.email, email));
  if (!item) throw new NotifyEmailError('MISSING');
  if (now - Date.parse(item.sentAt) < 60_000) throw new NotifyEmailError('TOO_SOON');
  return item.email;
}
/** 新しい合言葉に替える。前のメールは使えなくなる。 */
export const renewNotifyEmail = (env: Env, input: { email: string; tokenHash: string; staffId: string; now: number }): Promise<NotifyEmail[]> =>
  change(env, input.staffId, (saved) => {
    if (!saved.items.some((item) => !item.confirmed && sameEmail(item.email, input.email))) throw new NotifyEmailError('MISSING');
    return { ...saved, items: saved.items.map((item) => (!item.confirmed && sameEmail(item.email, input.email) ? waiting({ ...input, email: item.email }) : item)) };
  });

export const removeNotifyEmail = (env: Env, email: string, staffId: string): Promise<NotifyEmail[]> =>
  change(env, staffId, (saved, list) => {
    const target = list.find((item) => sameEmail(item.email, email));
    if (!target) throw new NotifyEmailError('MISSING');
    if (target.state === 'on' && list.filter((item) => item.state === 'on').length === 1) throw new NotifyEmailError('LAST');
    return without(env, saved, email);
  });
const without = (env: Env, saved: Saved, email: string): Saved => ({
  initial: saved.initial && !sameEmail(initialOf(env) ?? '', email), items: saved.items.filter((item) => !sameEmail(item.email, email)),
});

/** 運営メンバーを止めた時。同じアドレスが宛先にあれば外す。1件も無くなる時は、最初の1か所に戻る。 */
export async function dropMemberNotifyEmail(env: Env, email: string | null, staffId: string): Promise<boolean> {
  if (!email || !(await listNotifyEmails(env)).some((item) => sameEmail(item.email, email))) return false;
  await change(env, staffId, (saved) => without(env, saved, email));
  return true;
}

const alive = (item: Item, tokenHash: string, now: number): boolean => item.tokenHash === tokenHash && Date.parse(item.expiresAt) > now;
export async function findByToken(env: Env, tokenHash: string, now: number): Promise<{ email: string; confirmed: boolean } | null> {
  const item = parse(await getPlatformSetting(env.DB, NOTIFY_EMAILS_KEY)).items.find((row) => alive(row, tokenHash, now));
  return item ? { email: item.email, confirmed: item.confirmed } : null;
}
/** 本人が［受け取る］を押した時。もう確かめた後なら、そのまま成功にする。 */
export async function confirmNotifyEmail(env: Env, tokenHash: string, now: number): Promise<{ email: string; first: boolean }> {
  let found: Item | undefined;
  await change(env, 'notify-email-confirm', (saved) => {
    found = saved.items.find((item) => alive(item, tokenHash, now));
    if (!found) throw new NotifyEmailError('MISSING');
    return { ...saved, items: saved.items.map((item) => (item === found ? { ...item, confirmed: true } : item)) };
  });
  return { email: found!.email, first: !found!.confirmed };
}
