import { Hono } from 'hono';
import { acceptInquiryForm, inquiryAddress, readInquiryForm } from '../features/ops-inquiries/index.js';
import { clientIp } from '../services/admin-session.js';
import { verifyTurnstile } from '../services/turnstile.js';
import type { Env } from '../worker-env.js';

/** 公式サイト（別のドメイン）のお問い合わせフォームから送られてくる口。ログインは無い。 */
export const publicInquiries = new Hono<Env>();

const PATH = '/api/public/inquiries';
const MAX_BYTES = 32 * 1024;

/** フォームのあるサイトからの送信だけを、この口に限って許す。ほかの口の許可は変えない。 */
export function inquiryCorsOrigin(env: { INQUIRY_SITE_ORIGIN?: string }, origin: string | undefined, path: string): string | null {
  return path === PATH && origin && origin === env.INQUIRY_SITE_ORIGIN?.trim() ? origin : null;
}

publicInquiries.post(PATH, async (c) => {
  const site = c.env.INQUIRY_SITE_ORIGIN?.trim();
  if (!site || !inquiryAddress(c.env)) return c.json({ success: false, error: 'いまは受け付けられません' }, 503);
  if (c.req.header('origin') !== site) return c.json({ success: false, error: '送信元を確認できません' }, 403);
  const raw = await c.req.text();
  if (raw.length > MAX_BYTES) return c.json({ success: false, error: '内容が長すぎます' }, 413);
  let input: Record<string, unknown> | null = null;
  try { input = JSON.parse(raw) as Record<string, unknown>; } catch { /* 下で断る */ }
  const form = input && typeof input === 'object' && !Array.isArray(input) ? readInquiryForm(input) : null;
  if (!input || !form) return c.json({ success: false, error: '入力した内容を確かめてください' }, 400);
  const ip = clientIp(c);
  const robot = await verifyTurnstile(c.env, typeof input.turnstileToken === 'string' ? input.turnstileToken : null, ip, undefined, new URL(site).hostname);
  if (!robot.ok) {
    const broken = robot.reason === 'not_configured' || robot.reason === 'unavailable';
    return c.json({ success: false, error: 'ロボットでないことの確認ができませんでした' }, broken ? 503 : 403);
  }
  const result = await acceptInquiryForm(c.env, form, ip, (work) => c.executionCtx.waitUntil(work));
  if (result !== 'accepted') return c.json({ success: false, error: '送れる回数を超えました', retry: result === 'too_many_day' ? 'day' : 'hour' }, 429);
  // 迷惑の疑いで分けたことは、送り主に知らせない。
  return c.json({ success: true }, 201);
});
