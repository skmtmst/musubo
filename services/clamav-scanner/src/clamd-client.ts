import { createConnection, type Socket } from 'node:net';
import { buildCanaryPayload, matchesCanarySignature } from './definitions.js';

export type ClamdScanResult =
  | { status: 'clean' }
  | { status: 'infected'; signature: string }
  | { status: 'timeout' }
  | { status: 'error'; reason: string };

export type ClamdVersionResult =
  | {
      ok: true;
      engineVersion: string;
      dailyVersion: number;
      issuedAtMs: number;
    }
  | {
      ok: false;
      reason: 'clamd_version_unavailable' | 'clamd_version_unparseable';
    };

export interface ClamdClient {
  ping(timeoutMs?: number): Promise<boolean>;
  version(timeoutMs?: number): Promise<ClamdVersionResult>;
  reload(timeoutMs?: number): Promise<boolean>;
  probeCanary(bundleId: string, timeoutMs?: number): Promise<boolean>;
  scanBuffer(bytes: Uint8Array, timeoutMs: number): Promise<ClamdScanResult>;
}

export type ClamdTarget =
  | { kind: 'unix'; socketPath: string }
  | { kind: 'tcp'; host: string; port: number };

const INSTREAM_CHUNK_BYTES = 64 * 1024;
const ZPING = Buffer.from('zPING\0', 'ascii');
const ZVERSION = Buffer.from('zVERSION\0', 'ascii');
const ZRELOAD = Buffer.from('zRELOAD\0', 'ascii');
const ZINSTREAM = Buffer.from('zINSTREAM\0', 'ascii');
const ZERO_CHUNK = Buffer.alloc(4, 0);

/**
 * clamd の VERSION 応答（例: "ClamAV 1.4.6/28198/Mon Dec  1 06:26:42 2026"）を解釈し、
 * 実際にメモリへ読み込まれている daily 版番号と発行時刻を取り出す。
 */
export function parseClamdVersion(raw: string): ClamdVersionResult {
  const cleaned = raw.replace(/\0+$/, '').trim();
  const match = /^ClamAV\s+([^/\s]+)\/(\d+)\/(.+)$/.exec(cleaned);
  if (!match) {
    return { ok: false, reason: 'clamd_version_unparseable' };
  }
  const engineVersion = match[1] ?? '';
  const dailyVersion = Number.parseInt(match[2] ?? '', 10);
  const datePart = (match[3] ?? '').trim();
  if (!engineVersion || !Number.isSafeInteger(dailyVersion) || dailyVersion < 1) {
    return { ok: false, reason: 'clamd_version_unparseable' };
  }
  const issuedAtMs = Date.parse(datePart);
  if (!Number.isFinite(issuedAtMs) || issuedAtMs <= 0) {
    return { ok: false, reason: 'clamd_version_unparseable' };
  }
  return { ok: true, engineVersion, dailyVersion, issuedAtMs };
}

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
      return { status: 'infected', signature: signaturePart };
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

function sendSingleCommand(target: ClamdTarget, command: Buffer, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = connectTarget(target);
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (text: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(text);
    };
    const timer = setTimeout(() => finish(null), Math.max(100, timeoutMs));
    socket.once('error', () => finish(null));
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const merged = Buffer.concat(chunks);
      if (merged.includes(0) || merged.includes(10)) {
        finish(merged.toString('utf8'));
      }
    });
    socket.once('end', () => {
      if (chunks.length === 0) {
        finish(null);
        return;
      }
      finish(Buffer.concat(chunks).toString('utf8'));
    });
    socket.once('connect', () => {
      socket.write(command);
    });
  });
}

export function createSocketClamdClient(target: ClamdTarget): ClamdClient {
  const scanBuffer = (bytes: Uint8Array, timeoutMs: number): Promise<ClamdScanResult> =>
    new Promise((resolve) => {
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

  return {
    async ping(timeoutMs = 3000): Promise<boolean> {
      const reply = await sendSingleCommand(target, ZPING, timeoutMs);
      return reply !== null && reply.replace(/\0+$/, '').trim() === 'PONG';
    },

    async version(timeoutMs = 3000): Promise<ClamdVersionResult> {
      const reply = await sendSingleCommand(target, ZVERSION, timeoutMs);
      if (reply === null) {
        return { ok: false, reason: 'clamd_version_unavailable' };
      }
      return parseClamdVersion(reply);
    },

    async reload(timeoutMs = 5000): Promise<boolean> {
      const reply = await sendSingleCommand(target, ZRELOAD, timeoutMs);
      return reply !== null && reply.replace(/\0+$/, '').trim().startsWith('RELOADING');
    },

    async probeCanary(bundleId: string, timeoutMs = 2000): Promise<boolean> {
      const result = await scanBuffer(buildCanaryPayload(bundleId), timeoutMs);
      return result.status === 'infected' && matchesCanarySignature(result.signature, bundleId);
    },

    scanBuffer,
  };
}
