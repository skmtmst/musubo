import { afterEach, describe, expect, it, vi } from 'vitest';

/** 返事を順に返す偽の SMTP。null の番では接続を閉じる。 */
let replies: Array<string | null> = [];
const socketOf = () => {
  let feed!: ReadableStreamDefaultController<Uint8Array>;
  const next = () => {
    if (!replies.length) return;
    const reply = replies.shift()!;
    if (reply === null) feed.close();
    else feed.enqueue(new TextEncoder().encode(`${reply}\r\n`));
  };
  return {
    readable: new ReadableStream<Uint8Array>({ start(controller) { feed = controller; } }),
    writable: new WritableStream<Uint8Array>({ write: next }),
    greet: next,
  };
};
vi.mock('cloudflare:sockets', () => ({
  connect: () => {
    const plain = socketOf();
    plain.greet();
    return { ...plain, close() {}, startTls: () => ({ ...socketOf(), close() {} }) };
  },
}));

const { sendXServerMail } = await import('./xserver-mail.js');
const { isMailNotSent } = await import('./mail-not-sent.js');

const env = { DB: {} as D1Database, XSERVER_MAIL_HOST: 'h', XSERVER_MAIL_USER: 'u', XSERVER_MAIL_PASSWORD: 'p' };
const input = { to: 'a@example.com', from: 'f@example.com', subject: 's', body: 'b' };
const UNTIL_RCPT = ['220 hi', '250 ok', '220 tls', '250 ok', '334 u', '334 p', '235 ok', '250 from'];
const UNTIL_BODY = [...UNTIL_RCPT, '250 to', '354 go'];
const failWith = async (script: Array<string | null>) => {
  replies = [...script];
  return sendXServerMail(env, input).then(() => 'sent' as const, (error: unknown) => isMailNotSent(error));
};

describe('メールの失敗が「届いていない」と確定しているか', () => {
  afterEach(() => { replies = []; });
  it('最後まで受け付けられたら成功する', async () => {
    expect(await failWith([...UNTIL_BODY, '250 queued', '221 bye'])).toBe('sent');
  });
  it.each([
    ['宛先を断られた', [...UNTIL_RCPT, '550 no such user']],
    ['本文を渡す前に切れた', [...UNTIL_RCPT, null]],
    ['本文を渡した後に断られた（4xx）', [...UNTIL_BODY, '451 try later']],
    ['本文を渡した後に断られた（5xx）', [...UNTIL_BODY, '554 rejected']],
  ])('%s：届いていない', async (_name, script) => {
    expect(await failWith(script)).toBe(true);
  });
  it.each([
    ['本文を渡した後に切れた', [...UNTIL_BODY, null]],
    ['本文を渡した後に意味の分からない返事が来た', [...UNTIL_BODY, '299 ???']],
  ])('%s：届いたか分からない', async (_name, script) => {
    expect(await failWith(script)).toBe(false);
  });
  it('設定が無くて送り始められない：届いていない', async () => {
    const error = await sendXServerMail({ DB: {} as D1Database }, input).catch((caught: unknown) => caught);
    expect(isMailNotSent(error)).toBe(true);
  });
});
