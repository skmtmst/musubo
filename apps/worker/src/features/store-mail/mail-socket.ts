import { assertQaOutboundAllowed } from '../../services/staging-qa-safety.js';

const STEP_TIMEOUT_MS = 12_000;
const MAX_LINE_BYTES = 1024 * 1024;

/**
 * refused=名前とパスワードを断られた、unreachable=口につながらない・途中で切れた、protocol=約束と違う返事。
 * 相手のサーバーの返事の文は、宛先や名前を含むので持たない。
 */
export class StoreMailError extends Error {
  constructor(readonly kind: 'refused' | 'unreachable' | 'protocol') { super(`store_mail_${kind}`); }
}

async function within<T>(work: Promise<T>, ms = STEP_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new StoreMailError('unreachable')), ms); });
  try { return await Promise.race([work, expired]); }
  catch (error) { throw error instanceof StoreMailError ? error : new StoreMailError('unreachable'); }
  finally { clearTimeout(timer); }
}

/** 行と、決まった長さの読み取り。大きいメールでも、受け取った塊をつなぎ直さずに読む。 */
export class MailSocket {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private chunks: Uint8Array[] = [];
  private size = 0;

  private constructor(private readonly socket: Socket) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }

  /** tls=はじめから暗号、starttls=あいさつの後に暗号へ切り替える。暗号にしないままの通信は使わない。 */
  static async open(host: string, port: 993 | 465 | 587, timeoutMs?: number): Promise<MailSocket> {
    assertQaOutboundAllowed();
    try {
      const { connect } = await import('./open-socket.js');
      const socket = connect({ hostname: host, port }, { secureTransport: port === 587 ? 'starttls' : 'on', allowHalfOpen: false });
      // 開けなかった理由は opened で受け取る。closed 側の同じ失敗を、受け手のない失敗にしない。
      void socket.closed.catch(() => {});
      try { await within(socket.opened, timeoutMs); }
      catch (error) { void socket.close().catch(() => {}); throw error; }
      return new MailSocket(socket);
    } catch (error) { throw error instanceof StoreMailError ? error : new StoreMailError('unreachable'); }
  }

  private async fill(): Promise<void> {
    const { value, done } = await within(this.reader.read());
    if (done || !value) throw new StoreMailError('unreachable');
    this.chunks.push(value);
    this.size += value.byteLength;
  }

  private take(length: number): Uint8Array {
    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const head = this.chunks[0]!;
      const part = head.subarray(0, length - offset);
      out.set(part, offset);
      offset += part.byteLength;
      if (part.byteLength === head.byteLength) this.chunks.shift();
      else this.chunks[0] = head.subarray(part.byteLength);
    }
    this.size -= length;
    return out;
  }

  async readLine(): Promise<string> {
    let scanned = 0;
    let before = 0;
    for (;;) {
      for (; scanned < this.chunks.length; scanned += 1) {
        const chunk = this.chunks[scanned]!;
        const end = chunk.indexOf(10);
        if (end >= 0) return new TextDecoder().decode(this.take(before + end + 1)).replace(/\r?\n$/, '');
        before += chunk.byteLength;
      }
      if (this.size > MAX_LINE_BYTES) throw new StoreMailError('protocol');
      await this.fill();
    }
  }

  async readExact(length: number): Promise<Uint8Array> {
    while (this.size < length) await this.fill();
    return this.take(length);
  }

  async write(value: string): Promise<void> {
    await within(this.writer.write(new TextEncoder().encode(value)));
  }

  /** 587番のあいさつの後に呼ぶ。切り替え前に届いていた中身は、すり替えの恐れがあるので使わない。 */
  startTls(): MailSocket {
    if (this.size > 0) throw new StoreMailError('protocol');
    this.reader.releaseLock();
    this.writer.releaseLock();
    const secure = this.socket.startTls();
    void secure.closed.catch(() => {});
    return new MailSocket(secure);
  }

  close(): void { void this.socket.close().catch(() => {}); }
}
