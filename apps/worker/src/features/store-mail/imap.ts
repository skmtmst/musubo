import { bodyParts, type BodyPart } from './body-parts.js';
import { MailSocket, StoreMailError } from './mail-socket.js';

/** 文字の中に改行を入れて、別の命令を差し込めないようにする。 */
export function quoteImap(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value) || /[^\u0020-\u007e]/.test(value)) throw new StoreMailError('refused');
  return `"${value.replace(/["\\]/g, '\\$&')}"`;
}

/** 1回の返事で受け取る合計。相手が送り続けても、メモリを使い切らない。 */
const MAX_REPLY_BYTES = 12 * 1024 * 1024;
const NEVER_LOOK = /\\(?:Noselect|NonExistent|Junk|Trash|Drafts)\b/i;
/** 印の無いサーバーのための、迷惑メール・ごみ箱・下書きの名前（後ろの4つは日本語の名前）。 */
const NEVER_LOOK_NAME = /(?:^|[./"])(?:Trash|Junk|Junk E-?mail|Spam|Bulk Mail|Deleted(?: Items| Messages)?|Drafts?|&MFQwf3ux-|&MLQw33ux-|&j,dg0TDhMPww6w-|&Tgtm\+DBN-)"?$/i;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const imapDay = (date: Date) => `${date.getUTCDate()}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
/** 命令に入れられない文字がある時は、断りではなく「探せない」として扱う。 */
const searchable = (value: string) => value.length <= 400 && /^[\u0020-\u007e]+$/.test(value);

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
    let held = 0;
    for (;;) {
      const line = await this.socket.readLine();
      held += line.length;
      if (held > MAX_REPLY_BYTES) throw new StoreMailError('protocol');
      if (line.startsWith('+')) {
        // 断りの説明を待っているサーバーには、空の返事を返して結果を受け取る。
        await this.socket.write(payload === undefined ? '\r\n' : `${payload}\r\n`);
        payload = undefined;
        continue;
      }
      if (line.startsWith(`${tag} `)) {
        const result = line.slice(tag.length + 1);
        if (/^OK\b/i.test(result)) return { lines, literals };
        throw new StoreMailError(/^NO\b/i.test(result) && !/\[(?:UNAVAILABLE|INUSE|LIMIT|SERVERBUG)\]|too many/i.test(result) ? 'refused' : 'protocol');
      }
      if (/^\* BYE\b/i.test(line)) throw new StoreMailError('unreachable');
      lines.push(line);
      const literal = /\{(\d+)\}$/.exec(line);
      if (literal) {
        const length = Number(literal[1]);
        held += length;
        if (held > MAX_REPLY_BYTES) throw new StoreMailError('protocol');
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

  private async folders(): Promise<Array<{ flags: string; name: string }>> {
    const { lines } = await this.command('LIST "" "*"').catch(asProtocol);
    return lines.map((line) => /^\* LIST \(([^)]*)\) (?:"[^"]*"|NIL) (.+)$/i.exec(line))
      .flatMap((row) => row && !/[\r\n{}]/.test(row[2]!) ? [{ flags: row[1]!, name: row[2]! }] : []);
  }

  /** 受信トレイのほかに探す所。すべてのメールが先で、迷惑メール・ごみ箱・下書きは見ない。 */
  async otherFolders(): Promise<string[]> {
    const rows = (await this.folders()).filter((row) => !NEVER_LOOK.test(row.flags) && !NEVER_LOOK_NAME.test(row.name) && !/^"?INBOX"?$/i.test(row.name));
    return rows.sort((a, b) => Number(/\\All\b/i.test(b.flags)) - Number(/\\All\b/i.test(a.flags))).map((row) => row.name);
  }

  /** 読むだけで開く。開けないフォルダは飛ばせるように、偽を返す。 */
  async openFolder(name: string): Promise<boolean> {
    try { await this.command(`EXAMINE ${name}`); return true; }
    catch (error) { if (error instanceof StoreMailError && error.kind === 'refused') return false; throw error; }
  }

  async uidsWithMessageId(id: string): Promise<number[]> {
    return searchable(id) ? this.search(`HEADER Message-ID ${quoteImap(id)}`) : [];
  }

  async uidsFrom(sender: string, since: Date, before: Date): Promise<number[]> {
    return searchable(sender) ? this.search(`SINCE ${imapDay(since)} BEFORE ${imapDay(before)} FROM ${quoteImap(sender)}`) : [];
  }

  /** 同じ1通かを確かめるための、番号と差出人の行だけ。 */
  async identity(uid: number): Promise<Uint8Array | null> {
    const { literals } = await this.command(`UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (MESSAGE-ID FROM REPLY-TO)])`).catch(asProtocol);
    return literals[0] ?? null;
  }

  async parts(uid: number): Promise<BodyPart[]> {
    const { lines, literals } = await this.command(`UID FETCH ${uid} (BODYSTRUCTURE)`).catch(asProtocol);
    let used = 0;
    // 長さで届いた名前も、ほかと同じ引用符の形に直してから読む。
    const text = lines.map((line) => line.replace(/\{\d+\}$/, () => `"${new TextDecoder().decode(literals[used++]).replace(/["\\]/g, '\\$&')}"`)).join('');
    const at = text.search(/BODYSTRUCTURE \(/i);
    return at < 0 ? [] : bodyParts(text.slice(at + 'BODYSTRUCTURE '.length));
  }

  /** 1つの部分の、見出しと中身。部分に分かれていないメールは、全体の見出しを使う。 */
  async part(uid: number, part: BodyPart): Promise<[Uint8Array, Uint8Array | null]> {
    const read = async (section: string) => (await this.command(`UID FETCH ${uid} (BODY.PEEK[${section}])`).catch(asProtocol)).literals[0] ?? null;
    return [await read(part.single ? 'HEADER' : `${part.section}.MIME`) ?? new Uint8Array(), await read(part.section)];
  }

  /** 途中でもすぐ切る。 */
  drop(): void { this.socket.close(); }

  /** 送った返信を、お店のメールの「送信済み」にも残す。入れ物が分からない時は何もしない。 */
  async keepSent(raw: string): Promise<void> {
    const folders = await this.folders();
    const name = (folders.find((row) => /\\Sent\b/i.test(row.flags)) ?? folders.find((row) => /(?:^|[./"])(?:Sent|Sent Messages|Sent Items|&kAFP4W4IMH8-)"?$/i.test(row.name)))?.name;
    if (!name) return;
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
