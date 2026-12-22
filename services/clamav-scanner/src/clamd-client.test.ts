import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { createSocketClamdClient, parseClamdResponse, parseClamdVersion } from './clamd-client.js';
import { buildCanaryPayload } from './definitions.js';
import { makeEicarBytes, makeSyntheticPng } from './test-fixtures.js';

const servers: Server[] = [];

async function startMockClamd(options: {
  versionReply?: string;
  reloadReply?: string;
  onScan: (payload: Buffer, writeReply: (text: string) => void) => void;
}): Promise<number> {
  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let readingStream = false;
    const streamParts: Buffer[] = [];

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!readingStream) {
        if (buffer.subarray(0, 6).equals(Buffer.from('zPING\0', 'ascii'))) {
          socket.end(Buffer.from('PONG\0', 'ascii'));
          return;
        }
        if (buffer.subarray(0, 9).equals(Buffer.from('zVERSION\0', 'ascii'))) {
          const reply = options.versionReply ?? 'ClamAV 1.4.6/27500/Wed Dec  2 00:00:00 2026';
          socket.end(Buffer.from(`${reply}\0`, 'utf8'));
          return;
        }
        if (buffer.subarray(0, 8).equals(Buffer.from('zRELOAD\0', 'ascii'))) {
          const reply = options.reloadReply ?? 'RELOADING';
          socket.end(Buffer.from(`${reply}\0`, 'utf8'));
          return;
        }
        const prefix = Buffer.from('zINSTREAM\0', 'ascii');
        if (buffer.length >= prefix.length && buffer.subarray(0, prefix.length).equals(prefix)) {
          readingStream = true;
          buffer = buffer.subarray(prefix.length);
        }
      }
      if (readingStream) {
        while (buffer.length >= 4) {
          const size = buffer.readUInt32BE(0);
          if (size === 0) {
            const full = Buffer.concat(streamParts);
            options.onScan(full, (reply) => socket.end(Buffer.from(`${reply}\0`, 'utf8')));
            return;
          }
          if (buffer.length < 4 + size) return;
          streamParts.push(buffer.subarray(4, 4 + size));
          buffer = buffer.subarray(4 + size);
        }
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe('clamd ソケットクライアント', () => {
  test('VERSION 応答から実際に読み込まれた daily 版番号と日時を解釈する', () => {
    const parsed = parseClamdVersion('ClamAV 1.4.6/27512/Wed Dec  2 00:00:00 2026\0');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.engineVersion).toBe('1.4.6');
      expect(parsed.dailyVersion).toBe(27512);
      expect(parsed.issuedAtMs).toBeGreaterThan(0);
    }

    expect(parseClamdVersion('ClamAV 1.4.6')).toEqual({
      ok: false,
      reason: 'clamd_version_unparseable',
    });
    expect(parseClamdVersion('unexpected')).toEqual({
      ok: false,
      reason: 'clamd_version_unparseable',
    });
  });

  test('応答文字列の解釈で OK・FOUND 以外と上限超過を clean にしない', () => {
    expect(parseClamdResponse('stream: OK\0')).toEqual({ status: 'clean' });
    expect(parseClamdResponse('stream: Eicar-Signature FOUND\0')).toEqual({
      status: 'infected',
      signature: 'Eicar-Signature',
    });
    expect(parseClamdResponse('stream: Heuristics.Limits.Exceeded.MaxScanSize FOUND\0')).toEqual({
      status: 'infected',
      signature: 'Heuristics.Limits.Exceeded.MaxScanSize',
    });
    expect(parseClamdResponse('stream: INSTREAM size limit exceeded. ERROR\0')).toEqual({
      status: 'error',
      reason: 'clamd_unexpected_response',
    });
    expect(parseClamdResponse('UNKNOWN')).toEqual({
      status: 'error',
      reason: 'clamd_unexpected_response',
    });
    expect(parseClamdResponse('stream:  FOUND')).toEqual({
      status: 'error',
      reason: 'clamd_unexpected_response',
    });
  });

  test('PING・VERSION・RELOAD・canary 照合・INSTREAM が動作する', async () => {
    const eicar = Buffer.from(makeEicarBytes());
    const bundleId = 'm63-d27512-b339-abcdef012345';
    const canary = buildCanaryPayload(bundleId);
    const port = await startMockClamd({
      versionReply: 'ClamAV 1.4.6/27512/Wed Dec  2 00:00:00 2026',
      onScan: (payload, reply) => {
        if (payload.equals(canary)) {
          reply(`stream: ReleaseCanary.${bundleId}.UNOFFICIAL FOUND`);
        } else if (payload.includes(eicar)) {
          reply('stream: Eicar-Test-Signature FOUND');
        } else {
          reply('stream: OK');
        }
      },
    });

    const client = createSocketClamdClient({ kind: 'tcp', host: '127.0.0.1', port });
    expect(await client.ping()).toBe(true);
    expect(await client.reload()).toBe(true);
    const ver = await client.version();
    expect(ver.ok).toBe(true);
    if (ver.ok) expect(ver.dailyVersion).toBe(27512);
    expect(await client.probeCanary(bundleId)).toBe(true);
    expect(await client.probeCanary('m62-d27512-b339-000000000000')).toBe(false);
    expect(await client.scanBuffer(makeSyntheticPng(), 2000)).toEqual({ status: 'clean' });
    expect(await client.scanBuffer(makeEicarBytes(), 2000)).toEqual({
      status: 'infected',
      signature: 'Eicar-Test-Signature',
    });
  });

  test('応答が返らない場合は timeout を返し clean にしない', async () => {
    const port = await startMockClamd({
      onScan: () => {
        // 応答せず時間切れを発生させる
      },
    });
    const client = createSocketClamdClient({ kind: 'tcp', host: '127.0.0.1', port });
    expect(await client.scanBuffer(makeSyntheticPng(), 150)).toEqual({ status: 'timeout' });
  });

  test('clamd が ERROR を返した場合は error にする', async () => {
    const port = await startMockClamd({
      onScan: (_payload, reply) => {
        reply('stream: INSTREAM size limit exceeded. ERROR');
      },
    });
    const client = createSocketClamdClient({ kind: 'tcp', host: '127.0.0.1', port });
    expect(await client.scanBuffer(makeSyntheticPng(), 2000)).toEqual({
      status: 'error',
      reason: 'clamd_unexpected_response',
    });
  });
});
