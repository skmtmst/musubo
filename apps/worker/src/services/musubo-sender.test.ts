import { beforeEach, describe, expect, it, vi } from 'vitest';

const relay = vi.hoisted(() => vi.fn(async (..._input: unknown[]) => 'id'));
const smtp = vi.hoisted(() => vi.fn(async (..._input: unknown[]) => 'id'));
vi.mock('./support-relay.js', () => ({ sendViaXServerRelay: relay }));
vi.mock('./xserver-mail.js', () => ({ sendXServerMail: smtp }));

import type { Env } from '../worker-env.js';
import { routeInboundEmail } from './inbound-email-router.js';
import { isMailNotSent } from './mail-not-sent.js';
import { sendOperationEmail } from './operation-notifications.js';
import { sendPlainMail } from './plain-mail.js';

const send = vi.fn(async (_mail: Record<string, unknown>) => ({ messageId: 'm' }));
const env = { EMAIL: { send }, MUSUBO_NOTICE_EMAIL: 'notice@musubo.jp', XSERVER_RELAY_URL: 'https://relay.test', XSERVER_RELAY_SECRET: 's' } as unknown as Env['Bindings'];
const mail = { to: 'user@example.test', subject: '【musubo】パスワードの再設定', body: '文字版', html: '<p>HTML版</p>' };
const failure = (code?: string) => Object.assign(new Error('x'), code ? { code } : {});
beforeEach(() => { vi.clearAllMocks(); });

describe('musubo のお知らせの差出人', () => {
  it('musubo.jp の差出人で、文字版とHTML版を送り、共有のサーバーは使わない', async () => {
    await sendPlainMail(env, mail);
    expect(send).toHaveBeenCalledExactlyOnceWith({ from: { email: 'notice@musubo.jp', name: 'musubo' }, to: 'user@example.test', subject: mail.subject,
      text: '文字版', html: '<p>HTML版</p>', headers: { 'Auto-Submitted': 'auto-generated' } });
    expect(relay).not.toHaveBeenCalled();
  });
  it('件名の改行は空白にして送る', async () => {
    await sendPlainMail(env, { ...mail, subject: '【musubo】一行目\r\n二行目' });
    expect(send.mock.calls[0]?.[0].subject).toBe('【musubo】一行目 二行目');
  });
  it('店の運用のお知らせも同じ差出人で送る', async () => {
    await sendOperationEmail(env, { to: 'staff@example.test', subject: '【重要】緊急停止', body: '本文' });
    expect(send).toHaveBeenCalledOnce(); expect(relay).not.toHaveBeenCalled();
  });
  it.each([['然-NEN- の件名', env, '【然-NEN-】お知らせ'], ['差出人が無い環境', { ...env, MUSUBO_NOTICE_EMAIL: '' }, mail.subject], ['送る口が無い環境', { ...env, EMAIL: undefined }, mail.subject]])('%s は共有のサーバーで送る', async (_name, bindings, subject) => {
    await sendPlainMail(bindings as Env['Bindings'], { ...mail, subject });
    expect(send).not.toHaveBeenCalled(); expect(relay).toHaveBeenCalledOnce();
  });
  it.each(['E_DAILY_LIMIT_EXCEEDED', 'E_RATE_LIMIT_EXCEEDED', 'E_ACCOUNT_SUSPENDED', 'E_SENDER_NOT_VERIFIED', 'E_RECIPIENT_SUPPRESSED', 'E_VALIDATION_ERROR'])('受け付ける前に断られた時（%s）は、共有のサーバーで1通だけ送る', async (code) => {
    send.mockRejectedValueOnce(failure(code)); await sendPlainMail(env, mail); expect(relay).toHaveBeenCalledOnce();
  });
  it.each([[undefined, false], ['E_INTERNAL_SERVER_ERROR', false], ['E_DELIVERY_FAILED', true]])('届いたか分からない・相手が断った時（%s）は、2通目を送らずに失敗を返す', async (code, notSent) => {
    send.mockRejectedValueOnce(failure(code));
    const error = await sendPlainMail(env, mail).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(`musubo_mail_failed:${code ?? 'unknown'}`);
    expect(relay).not.toHaveBeenCalled(); expect(smtp).not.toHaveBeenCalled(); expect(isMailNotSent(error)).toBe(notSent);
  });
});

it.each(['notice@musubo.jp', 'Notice-STG@musubo.jp'])('送るだけのアドレス（%s）への返事は断り、然-NEN- の受信箱に入れない', async (to) => {
  const setReject = vi.fn(); const handlers = { receiveRestaurantIntakeEmail: vi.fn(), receiveSupportEmail: vi.fn() };
  await routeInboundEmail({ to, from: 'a@example.test', setReject } as unknown as ForwardableEmailMessage, env, handlers);
  expect(setReject).toHaveBeenCalledOnce(); expect(handlers.receiveSupportEmail).not.toHaveBeenCalled();
});
