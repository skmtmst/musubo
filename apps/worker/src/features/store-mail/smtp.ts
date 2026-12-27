import { MailSocket, StoreMailError } from './mail-socket.js';

export type SmtpLogin = { host: string; port: 465 | 587; user: string; password: string };

function base64(value: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function answer(socket: MailSocket): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  for (;;) {
    const line = await socket.readLine();
    if (!/^\d{3}[ -]?/.test(line) || lines.length > 100) throw new StoreMailError('protocol');
    lines.push(line);
    if (line[3] !== '-') return { code: Number(line.slice(0, 3)), lines };
  }
}

async function ask(socket: MailSocket, command: string, expected: number): Promise<string[]> {
  await socket.write(`${command}\r\n`);
  const { code, lines } = await answer(socket);
  if (code !== expected) throw new StoreMailError(code >= 500 && code < 600 ? 'refused' : 'protocol');
  return lines;
}

/** 送る口に入った状態の接続。名前とパスワードは、暗号にした後にだけ送る。 */
async function signIn(login: SmtpLogin, timeoutMs?: number): Promise<MailSocket> {
  let socket = await MailSocket.open(login.host, login.port, timeoutMs);
  try {
    if ((await answer(socket)).code !== 220) throw new StoreMailError('unreachable');
    const hello = 'EHLO musubo.jp';
    let offers = await ask(socket, hello, 250);
    if (login.port === 587) {
      if (!offers.some((line) => /^250[ -]STARTTLS\b/i.test(line))) throw new StoreMailError('protocol');
      await ask(socket, 'STARTTLS', 220);
      socket = socket.startTls();
      offers = await ask(socket, hello, 250);
    }
    if (offers.some((line) => /^250[ -]AUTH\b.*\bPLAIN\b/i.test(line))) {
      await ask(socket, `AUTH PLAIN ${base64(`\u0000${login.user}\u0000${login.password}`)}`, 235);
    } else {
      await ask(socket, 'AUTH LOGIN', 334);
      await ask(socket, base64(login.user), 334);
      await ask(socket, base64(login.password), 235);
    }
    return socket;
  } catch (error) { socket.close(); throw error; }
}

/** 送る口に入れるかを確かめる。465番がだめな時だけ587番を試し、使えた番号を返す。 */
export async function checkSmtp(host: string, user: string, password: string): Promise<465 | 587> {
  for (const port of [465, 587] as const) {
    try {
      const socket = await signIn({ host, port, user, password }, 8_000);
      await ask(socket, 'QUIT', 221).catch(() => undefined);
      socket.close();
      return port;
    } catch (error) {
      if (port === 587 || (error instanceof StoreMailError && error.kind === 'refused')) throw error;
    }
  }
  throw new StoreMailError('unreachable');
}

export type OutgoingMail = {
  from: string; fromName: string; to: string; subject: string; text: string;
  messageId: string; inReplyTo: string | null; references: string | null; date: Date;
};

const oneLine = (value: string): string => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
/** 長い見出しは、文字の途中で切らずに分けて包む。 */
function words(value: string): string {
  const parts: string[] = [];
  let part = '';
  for (const letter of oneLine(value)) {
    if (new TextEncoder().encode(part + letter).byteLength > 42) { parts.push(part); part = ''; }
    part += letter;
  }
  return [...parts, part].map((item) => `=?UTF-8?B?${base64(item)}?=`).join('\r\n ');
}
const ids = (value: string): string => (value.match(/<[^<>\s]{1,250}>/g) ?? []).slice(-20).join('\r\n ');

export function composeMail(mail: OutgoingMail): string {
  const replying = mail.inReplyTo ? ids(mail.inReplyTo) : '';
  const chain = ids(`${mail.references ?? ''} ${mail.inReplyTo ?? ''}`);
  return [
    `Date: ${mail.date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${mail.messageId}`,
    `From: ${words(mail.fromName)} <${mail.from}>`,
    `To: <${mail.to}>`,
    `Subject: ${words(mail.subject)}`,
    ...(replying ? [`In-Reply-To: ${replying}`] : []),
    ...(chain ? [`References: ${chain}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(mail.text.replace(/\r?\n/g, '\r\n')).match(/.{1,76}/g)?.join('\r\n') ?? '',
    '',
  ].join('\r\n');
}

/** unknown は、本文を渡した後に返事が途切れ、届いたか分からない時。それより前の失敗は投げる。 */
export async function sendMail(login: SmtpLogin, mail: Pick<OutgoingMail, 'from' | 'to'>, raw: string): Promise<'sent' | 'unknown'> {
  const socket = await signIn(login);
  let handed = false;
  try {
    await ask(socket, `MAIL FROM:<${mail.from}>`, 250).catch(notLogin);
    await ask(socket, `RCPT TO:<${mail.to}>`, 250).catch(notLogin);
    await ask(socket, 'DATA', 354).catch(notLogin);
    handed = true;
    // 中身は base64 と見出しだけなので、点で始まる行は無い。
    await socket.write(`${raw}.\r\n`);
    const { code } = await answer(socket);
    if (code >= 400 && code < 600) { handed = false; throw new StoreMailError('protocol'); }
    if (code !== 250) return 'unknown';
    await ask(socket, 'QUIT', 221).catch(() => undefined);
    return 'sent';
  } catch (error) {
    if (handed) return 'unknown';
    throw error;
  } finally { socket.close(); }
}

function notLogin(error: unknown): never {
  throw error instanceof StoreMailError && error.kind === 'refused' ? new StoreMailError('protocol') : error;
}
