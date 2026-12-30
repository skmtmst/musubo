import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';

const mail = vi.hoisted(() => ({ send: vi.fn(async () => {}) }));
vi.mock('./plain-mail.js', () => ({ sendPlainMail: mail.send }));

import { sendAlreadyRegisteredMail, sendPasswordResetMail } from './auth-mail.js';
import { MAIL_LOGO_ROW } from './musubo-mail-layout.js';
import { announcementMailHtml, supportReceiptMailHtml, supportReplyMailHtml, unfamiliarLoginMailHtml } from './musubo-notice-mails.js';
import { sendOpsInviteMail } from './ops-invite-mail.js';
import { sendStaffEmailChangeCompletedEmail, sendStaffEmailChangeConfirmEmail, sendStaffEmailChangeNoticeEmail } from './staff-invite.js';
import { notifyStaffAccessChanged } from './staff-security-notice.js';

const env = { DEPLOY_ENV: 'production' } as unknown as Env['Bindings'];
const sent = () => mail.send.mock.calls.at(-1)?.[1 as never] as unknown as { to: string; subject: string; body: string; html?: string };
beforeEach(() => mail.send.mockClear());

describe('お知らせのメールの飾り', () => {
  const url = 'https://admin.example.com/open#token=abc';
  it.each([
    ['パスワードの再設定', () => sendPasswordResetMail(env, { email: 'a@example.com', name: '見本', resetUrl: url }), 'パスワードを設定する'],
    ['登録済み', () => sendAlreadyRegisteredMail(env, { email: 'a@example.com', loginUrl: url, forgotUrl: `${url}2` }), 'パスワードを忘れた場合はこちら'],
    ['運営の招待', () => sendOpsInviteMail(env, { email: 'a@example.com', inviterName: '見本', acceptUrl: url, existingAccount: true }), 'ログインすると'],
    ['メールアドレス変更の確認', () => sendStaffEmailChangeConfirmEmail(env, { name: '見本', email: 'a@example.com', confirmUrl: url }), '変更を確認する'],
  ])('%s は文字だけの版と飾りの版を一緒に送り、どちらにも同じURLが入る', async (_name, run, label) => {
    await run();
    expect(sent().body).toContain(url);
    expect(sent().html).toContain(`href="${url}"`);
    expect(sent().html).toContain(label);
  });

  it('URLが https でない時も止めず、文字だけの版で送る', async () => {
    await sendPasswordResetMail(env, { email: 'a@example.com', name: '見本', resetUrl: 'http://localhost:3000/reset' });
    expect(sent().body).toContain('http://localhost:3000/reset');
    expect(sent().html).toBeUndefined();
  });

  it('管理画面のURLが空の時は飾りを作らない（送信は呼び出し側が文字だけで続ける）', () => {
    expect(announcementMailHtml({ staffName: '見本', subject: '件名', body: '本文', adminUrl: '' })).toBeUndefined();
    expect(supportReplyMailHtml({ staffName: '見本', ticketLabel: '#MB-1', subject: '件名', reply: '返信', opsName: '運営', adminUrl: '' })).toBeUndefined();
  });

  it('名前・件名・本文・宛先に入ったHTMLを動かさず、改行と字下げを残す', () => {
    const bad = '<img src=x onerror=alert(1)>"\'';
    for (const html of [
      unfamiliarLoginMailHtml({ name: bad, at: bad, device: bad, origin: bad }),
      announcementMailHtml({ staffName: bad, subject: bad, body: bad, adminUrl: 'https://admin.example.com' }),
      supportReceiptMailHtml({ name: bad, followUp: true, rows: [{ label: '件名', value: bad }], body: bad, attachmentUrls: [] }),
    ]) {
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      // 画像は公式のロゴだけ。
      expect(html!.replace(MAIL_LOGO_ROW, '')).not.toContain('<img');
    }
    const html = supportReceiptMailHtml({ name: '見本', followUp: false, rows: [], body: '1.\n   字下げ', attachmentUrls: [] });
    expect(html).toContain('white-space:pre-wrap;">1.\n   字下げ</p>');
  });

  it('添付は番号のリンクにし、https でない添付がある時は飾りを作らない', () => {
    const input = { name: '見本', followUp: false, rows: [], body: '本文' };
    const html = supportReceiptMailHtml({ ...input, attachmentUrls: ['https://api.example.com/images/a', 'https://api.example.com/images/b'] });
    expect(html).toContain('添付 1');
    expect(html).toContain('添付 2');
    expect(supportReceiptMailHtml({ ...input, attachmentUrls: ['javascript:alert(1)'] })).toBeUndefined();
  });

  it('メールアドレス変更の知らせと完了は、新しい宛先を両方の版に書く', async () => {
    for (const send of [sendStaffEmailChangeNoticeEmail, sendStaffEmailChangeCompletedEmail]) {
      await send(env, { name: '見本', email: 'old@example.com', next: 'new@example.com' });
      expect(sent().to).toBe('old@example.com');
      expect(sent().body).toContain('new@example.com');
      expect(sent().html).toContain('new@example.com');
    }
  });

  it('権限の変更は、文字だけの版と飾りの版に同じ日時を書く', async () => {
    await expect(notifyStaffAccessChanged(env, { id: 's', name: '見本', email: 'a@example.com', tenant_id: 't', notification_preferences: null, is_active: 1 } as never)).resolves.toBe('sent');
    const at = /日時: (.+)/.exec(sent().body)?.[1];
    expect(at).toBeTruthy();
    expect(sent().html).toContain(`>${at}</strong>`);
  });
});
