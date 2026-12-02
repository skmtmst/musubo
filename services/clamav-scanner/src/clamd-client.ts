import { createConnection, type Socket } from 'node:net';

export type ClamdScanResult =
  | { status: 'clean' }
  | { status: 'infected' }
  | { status: 'timeout' }
  | { status: 'error'; reason: string };

export interface ClamdClient {
  ping(timeoutMs?: number): Promise<boolean>;
  scanBuffer(bytes: Uint8Array, timeoutMs: number): Promise<ClamdScanResult>;
}

export type ClamdTarget =
  | { kind: 'unix'; socketPath: string }
  | { kind: 'tcp'; host: string; port: number };

const INSTREAM_CHUNK_BYTES = 64 * 1024;
const ZPING = Buffer.from('zPING\0', 'ascii');
const ZINSTREAM = Buffer.from('zINSTREAM\0', 'ascii');
const ZERO_CHUNK = Buffer.alloc(4, 0);

/**
 * clamd の応答文字列を厳格に解釈する。
 * OK と FOUND 以外はすべて error とし、不明な応答を clean に変換しない。
 */
export function parseClamdResponse(raw: string): ClamdScanResult {
  const cleaned = raw.replace(/\0+$/, '').trim();
  if (cleaned === 'stream: OK') {
    return { status: 'clean' };
  }
  if (cleaned.startsWith('stream: ') && cleaned.endsWith(' FOUND')) {
    const signaturePart = cleaned.slice('stream: '.length, -' FOUND'.length).trim();
    if (signaturePart.length > 0) {
      return { status: 'infected' };
    }
  }
  return { status: 'error', reason: 'clamd_unexpected_response' };
}

function connectTarget(target: ClamdTarget): Socket {
  return target.kind === 'unix'
    ? createConnection({ path: target.socketPath })
    : createConnection({ host: target.host, port: target.port });
}

function writeChunk(socket: Socket, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32BE(chunk.byteLength, 0);
    const payload = Buffer.concat([header, chunk]);
    if (socket.write(payload)) {
      resolve();
      return;
    }
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      socket.off('drain', onDrain);
      socket.off('error', onError);
    };
    socket.once('drain', onDrain);
    socket.once('error', onError);
  });
}

export function createSocketClamdClient(target: ClamdTarget): ClamdClient {
  return {
    ping(timeoutMs = 3000): Promise<boolean> {
      return new Promise((resolve) => {
        const socket = connectTarget(target);
        const chunks: Buffer[] = [];
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          resolve(ok);
        };
        const timer = setTimeout(() => finish(false), Math.max(100, timeoutMs));
        socket.once('error', () => finish(false));
        socket.on('data', (chunk) => {
          chunks.push(chunk);
          const text = Buffer.concat(chunks).toString('ascii');
          if (text.includes('\0') || text.includes('\n')) {
            finish(text.replace(/\0+$/, '').trim() === 'PONG');
          }
        });
        socket.once('end', () => {
          const text = Buffer.concat(chunks).toString('ascii').replace(/\0+$/, '').trim();
          finish(text === 'PONG');
        });
        socket.once('connect', () => {
          socket.write(ZPING);
        });
      });
    },

    scanBuffer(bytes: Uint8Array, timeoutMs: number): Promise<ClamdScanResult> {
      return new Promise((resolve) => {
        const socket = connectTarget(target);
        const chunks: Buffer[] = [];
        let settled = false;
        const finish = (result: ClamdScanResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          resolve(result);
        };
        const timer = setTimeout(() => finish({ status: 'timeout' }), Math.max(100, timeoutMs));
        socket.once('error', () => finish({ status: 'error', reason: 'clamd_socket_error' }));
        socket.on('data', (chunk) => {
          chunks.push(chunk);
          const merged = Buffer.concat(chunks);
          if (merged.includes(0) || merged.includes(10)) {
            finish(parseClamdResponse(merged.toString('utf8')));
          }
        });
        socket.once('end', () => {
          if (chunks.length === 0) {
            finish({ status: 'error', reason: 'clamd_empty_response' });
            return;
          }
          finish(parseClamdResponse(Buffer.concat(chunks).toString('utf8')));
        });
        socket.once('connect', async () => {
          try {
            socket.write(ZINSTREAM);
            for (let offset = 0; offset < bytes.byteLength; offset += INSTREAM_CHUNK_BYTES) {
              if (settled) return;
              const slice = bytes.subarray(offset, Math.min(offset + INSTREAM_CHUNK_BYTES, bytes.byteLength));
              await writeChunk(socket, slice);
            }
            if (!settled) socket.write(ZERO_CHUNK);
          } catch {
            finish({ status: 'error', reason: 'clamd_write_error' });
          }
        });
      });
    },
  };
}
