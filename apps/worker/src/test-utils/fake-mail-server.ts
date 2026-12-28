/** 試験用のメールサーバー。`cloudflare:sockets` の connect と同じ形で、IMAP と SMTP の返事をする。 */
import { bodyStructure, searchMails, section } from './fake-mail-parts.js';
export type FakeMail = { uid: number; raw: string; size?: number };
export class FakeMailServer {
  hosts = new Set<string>(['mail.example.com']);
  password = 'secret';
  uidValidity = '7';
  mails: FakeMail[] = [];
  /** 受信トレイのほかのフォルダ。名前は LIST の返事と同じ形。 */
  folders: Record<string, { flags: string; mails: FakeMail[] }> = {};
  sent: Array<{ from: string; to: string; raw: string }> = [];
  kept: string[] = [];
  commands: string[] = [];
  connections: string[] = [];
  smtp: 'ok' | 'refuse_login' | 'refuse_recipient' | 'cut_after_body' = 'ok';
  smtpPorts = new Set([465, 587]);

  get uidNext(): number { return Math.max(0, ...this.mails.map((mail) => mail.uid)) + 1; }

  connect = ({ hostname, port }: { hostname: string; port: number }) => {
    this.connections.push(`${hostname}:${port}`);
    const known = this.hosts.has(hostname) && (port === 993 || this.smtpPorts.has(port));
    const make = (secure: boolean, greets = true): Record<string, unknown> => {
      let push: ReadableStreamDefaultController<Uint8Array>;
      const readable = new ReadableStream<Uint8Array>({ start(controller) { push = controller; } });
      const say = (text: string) => push.enqueue(new TextEncoder().encode(text));
      const end = () => { try { push.close(); } catch { /* 閉じた後 */ } };
      const handle = port === 993 ? this.imap(say, end) : this.smtpSession(say, end, secure, greets);
      let buffer = '';
      const writable = new WritableStream<Uint8Array>({ write(chunk) { buffer = handle(buffer + new TextDecoder().decode(chunk)); } });
      const closed = Promise.resolve();
      return { readable, writable, closed, opened: known ? Promise.resolve({}) : Promise.reject(new Error('refused')), close: async () => end(), startTls: () => make(true, false) };
    };
    return make(port !== 587);
  };

  private lines(on: (line: string) => void, waiting: () => number): (buffer: string) => string {
    return (buffer) => {
      for (;;) {
        const need = waiting();
        if (need > 0) {
          if (new TextEncoder().encode(buffer).byteLength < need) return buffer;
          const bytes = new TextEncoder().encode(buffer);
          on(new TextDecoder().decode(bytes.slice(0, need)));
          buffer = new TextDecoder().decode(bytes.slice(need));
          continue;
        }
        const at = buffer.indexOf('\r\n');
        if (at < 0) return buffer;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        on(line);
      }
    };
  }

  private imap(say: (text: string) => void, end: () => void) {
    say('* OK ready\r\n');
    let need = 0;
    let tag = '';
    let opened = () => this.mails;
    return this.lines((line) => {
      if (need > 0) { need = 0; this.kept.push(line); tag = `${tag} OK done`; return; }
      if (!line && tag.endsWith('OK done')) { say(`${tag}\r\n`); return; }
      const [id = '', ...rest] = line.split(' ');
      const command = rest.join(' ');
      this.commands.push(command);
      const ok = () => say(`${id} OK done\r\n`);
      if (command.startsWith('LOGIN')) { if (command.endsWith(`"${this.password}"`)) ok(); else say(`${id} NO [AUTHENTICATIONFAILED] customer@example.com denied\r\n`); return; }
      if (command === 'EXAMINE INBOX') { opened = () => this.mails; say(`* OK [UIDVALIDITY ${this.uidValidity}] ok\r\n* OK [UIDNEXT ${this.uidNext}] ok\r\n`); return ok(); }
      const examine = /^EXAMINE (.+)$/.exec(command);
      if (examine) { opened = () => this.folders[examine[1]!]?.mails ?? []; return ok(); }
      const find = /^UID SEARCH ((?:HEADER|SINCE) .+)$/.exec(command);
      if (find) { say(`* SEARCH ${searchMails(opened(), find[1]!).join(' ')}\r\n`); return ok(); }
      const search = /^UID SEARCH UID (\d+):\*$/.exec(command);
      if (search) {
        const found = this.mails.filter((mail) => mail.uid >= Number(search[1]));
        say(`* SEARCH ${(found.length ? found : this.mails.slice(-1)).map((mail) => mail.uid).join(' ')}\r\n`);
        return ok();
      }
      const fetch = /^UID FETCH (\d+) \((.+)\)$/.exec(command);
      if (fetch) {
        const mail = opened().find((row) => row.uid === Number(fetch[1]));
        if (mail && fetch[2] === 'RFC822.SIZE') say(`* 1 FETCH (UID ${mail.uid} RFC822.SIZE ${mail.size ?? new TextEncoder().encode(mail.raw).byteLength})\r\n`);
        else if (mail && fetch[2] === 'BODYSTRUCTURE') say(`* 1 FETCH (UID ${mail.uid} BODYSTRUCTURE ${bodyStructure(mail.raw)})\r\n`);
        else if (mail) {
          const part = /PEEK\[(\d+)(\.MIME)?\]/.exec(fetch[2]!);
          const body = part ? section(mail.raw, Number(part[1]), Boolean(part[2])) : fetch[2]!.includes('HEADER') ? `${mail.raw.split('\r\n\r\n')[0]}\r\n\r\n` : mail.raw;
          say(`* 1 FETCH (UID ${mail.uid} BODY[] {${new TextEncoder().encode(body).byteLength}}\r\n${body})\r\n`);
        }
        return ok();
      }
      if (command.startsWith('LIST')) { say('* LIST (\\HasNoChildren) "." INBOX\r\n* LIST (\\HasNoChildren \\Sent) "." "Sent Box"\r\n'); for (const [name, folder] of Object.entries(this.folders)) say(`* LIST (${folder.flags}) "/" ${name}\r\n`); return ok(); }
      const append = /^APPEND "Sent Box" \(\\Seen\) \{(\d+)\}$/.exec(command);
      if (append) { need = Number(append[1]); tag = id; say('+ go\r\n'); return; }
      if (command === 'LOGOUT') { ok(); end(); return; }
      say(`${id} BAD unknown\r\n`);
    }, () => need);
  }

  private smtpSession(say: (text: string) => void, end: () => void, secure: boolean, greets: boolean) {
    if (greets) say('220 ready\r\n');
    let data: string[] | null = null;
    let from = '';
    let to = '';
    const greet = () => say(`250-example\r\n${secure ? '250-AUTH LOGIN PLAIN' : '250-STARTTLS'}\r\n250 OK\r\n`);
    return this.lines((line) => {
      if (data) {
        if (line !== '.') { data.push(line); return; }
        this.sent.push({ from, to, raw: data.join('\r\n') });
        data = null;
        if (this.smtp === 'cut_after_body') end(); else say('250 queued\r\n');
        return;
      }
      if (line.startsWith('EHLO')) return greet();
      if (line === 'STARTTLS') { say('220 go\r\n'); return; }
      if (line.startsWith('AUTH PLAIN')) { say(this.smtp === 'refuse_login' || !atob(line.slice(11)).endsWith(`\u0000${this.password}`) ? '535 5.7.8 denied\r\n' : '235 ok\r\n'); return; }
      if (line.startsWith('MAIL FROM')) { from = line; say('250 ok\r\n'); return; }
      if (line.startsWith('RCPT TO')) { to = line; say(this.smtp === 'refuse_recipient' ? '550 no such user\r\n' : '250 ok\r\n'); return; }
      if (line === 'DATA') { data = []; say('354 go\r\n'); return; }
      if (line === 'QUIT') { say('221 bye\r\n'); end(); }
    }, () => 0);
  }
}
