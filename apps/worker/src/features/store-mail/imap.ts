import { MailSocket, StoreMailError } from './mail-socket.js';

/** 文字の中に改行を入れて、別の命令を差し込めないようにする。 */
export function quoteImap(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value) || /[^\u0020-\u007e]/.test(value)) throw new StoreMailError('refused');
  return `"${value.replace(/["\\]/g, '\\$&')}"`;
}

export type MailboxState = { uidValidity: string; uidNext: number };

/** 受信トレイを読むだけの接続。お店のメールの既読・未読は変えず、メールも消さない。 */
export class ImapInbox {
  private count = 0;
  private constructor(private readonly socket: MailSocket) {}

  static async open(host: string, timeoutMs?: number): Promise<ImapInbox> {
    const socket = await MailSocket.open(host, 993, timeoutMs);
    try {
      if (!/^\* OK\b/i.test(await socket.readLine())) throw new StoreMailError('protocol');
      return new ImapInbox(socket);
    } catch (error) { socket.close(); throw error; }
  }

  /** `{数}` の後に続く中身は、行として読まずに長さで受け取る。 */
  private async command(text: string, payload?: string): Promise<{ lines: string[]; literals: Uint8Array[] }> {
    const tag = `M${(this.count += 1)}`;
    await this.socket.write(`${tag} ${text}\r\n`);
    const lines: string[] = [];
    const literals: Uint8Array[] = [];
    for (;;) {
      const line = await this.socket.readLine();
      if (line.startsWith('+')) {
        // 断りの説明を待っているサーバーには、空の返事を返して結果を受け取る。
        await this.socket.write(payload === undefined ? '\r\n' : `${payload}\r\n`);
        payload = undefined;
        continue;
      }
      if (line.startsWith(`${tag} `)) {
        const result = line.slice(tag.length + 1);
        if (/^OK\b/i.test(result)) return { lines, literals };
        throw new StoreMailError(/^NO\b/i.test(result) && !/\[(?:UNAVAILABLE|INUSE|LIMIT|SERVERBUG)\]/i.test(result) ? 'refused' : 'protocol');
      }
      if (/^\* BYE\b/i.test(line)) throw new StoreMailError('unreachable');
      lines.push(line);
      const literal = /\{(\d+)\}$/.exec(line);
      if (literal) {
        const length = Number(literal[1]);
        if (length > 11 * 1024 * 1024) throw new StoreMailError('protocol');
        literals.push(await this.socket.readExact(length));
      }
    }
  }

  async login(user: string, password: string): Promise<void> {
    await this.command(`LOGIN ${quoteImap(user)} ${quoteImap(password)}`);
  }

  async openInbox(): Promise<MailboxState> {
    const { lines } = await this.command('EXAMINE INBOX').catch(asProtocol);
    const read = (name: string) => lines.map((line) => new RegExp(`\\[${name} (\\d+)\\]`, 'i').exec(line)?.[1]).find(Boolean);
    const uidValidity = read('UIDVALIDITY');
    if (!uidValidity) throw new StoreMailError('protocol');
    const next = Number(read('UIDNEXT'));
    return { uidValidity, uidNext: next > 0 ? next : Math.max(0, ...(await this.search('ALL'))) + 1 };
  }

  private async search(query: string): Promise<number[]> {
    const { lines } = await this.command(`UID SEARCH ${query}`).catch(asProtocol);
    return lines.flatMap((line) => /^\* SEARCH\b(.*)$/i.exec(line)?.[1]?.trim().split(/\s+/) ?? [])
      .map(Number).filter((uid) => Number.isSafeInteger(uid) && uid > 0).sort((a, b) => a - b);
  }

  /** 新しい物が無い時も最後の1通を返すサーバーがあるので、番号で確かめる。 */
  async uidsAfter(lastUid: number): Promise<number[]> {
    return (await this.search(`UID ${lastUid + 1}:*`)).filter((uid) => uid > lastUid);
  }

  async size(uid: number): Promise<number | null> {
    const { lines } = await this.command(`UID FETCH ${uid} (RFC822.SIZE)`).catch(asProtocol);
    const size = lines.map((line) => /RFC822\.SIZE (\d+)/i.exec(line)?.[1]).find(Boolean);
    return size ? Number(size) : null;
  }

  async fetch(uid: number, part: 'whole' | 'headers'): Promise<Uint8Array | null> {
    const { literals } = await this.command(`UID FETCH ${uid} (BODY.PEEK[${part === 'headers' ? 'HEADER' : ''}])`).catch(asProtocol);
    return literals[0] ?? null;
  }

  /** 送った返信を、お店のメールの「送信済み」にも残す。入れ物が分からない時は何もしない。 */
  async keepSent(raw: string): Promise<void> {
    const { lines } = await this.command('LIST "" "*"').catch(asProtocol);
    const folders = lines.map((line) => /^\* LIST \(([^)]*)\) (?:"[^"]*"|NIL) (.+)$/i.exec(line)).filter((row) => row !== null);
    const sent = folders.find((row) => /\\Sent\b/i.test(row[1]!)) ?? folders.find((row) => /(?:^|[./"])(?:Sent|Sent Messages|Sent Items|&kAFP4W4IMH8-)"?$/i.test(row[2]!));
    const name = sent?.[2];
    if (!name || /[\r\n{}]/.test(name)) return;
    const length = new TextEncoder().encode(raw).byteLength;
    await this.command(`APPEND ${name} (\\Seen) {${length}}`, raw);
  }

  async close(): Promise<void> {
    await this.command('LOGOUT').catch(() => undefined);
    this.socket.close();
  }
}

/** ログインの後の断りは、パスワードの間違いではない。 */
function asProtocol(error: unknown): never {
  throw error instanceof StoreMailError && error.kind === 'refused' ? new StoreMailError('protocol') : error;
}
