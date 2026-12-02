import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { createSocketClamdClient, parseClamdResponse } from './clamd-client.js';
import { makeEicarBytes, makeSyntheticPng } from './test-fixtures.js';

const servers: Server[] = [];

async function startMockClamd(handler: (payload: Buffer, writeReply: (text: string) => void) => void): Promise<number> {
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
            handler(full, (reply) => socket.end(Buffer.from(`${reply}\0`, 'utf8')));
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
  test('応答文字列の解釈で OK・FOUND 以外を clean にしない', () => {
    expect(parseClamdResponse('stream: OK\0')).toEqual({ status: 'clean' });
    expect(parseClamdResponse('stream: Eicar-Signature FOUND\0')).toEqual({ status: 'infected' });
    expect(parseClamdResponse('stream: Size limit exceeded. ERROR\0')).toEqual({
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

  test('PING と INSTREAM で合成画像と EICAR 文字列を判定できる', async () => {
    const eicar = Buffer.from(makeEicarBytes());
    const port = await startMockClamd((payload, reply) => {
      if (payload.includes(eicar)) {
        reply('stream: Eicar-Test-Signature FOUND');
      } else {
        reply('stream: OK');
      }
    });

    const client = createSocketClamdClient({ kind: 'tcp', host: '127.0.0.1', port });
    expect(await client.ping()).toBe(true);
    expect(await client.scanBuffer(makeSyntheticPng(), 2000)).toEqual({ status: 'clean' });
    expect(await client.scanBuffer(makeEicarBytes(), 2000)).toEqual({ status: 'infected' });
  });

  test('応答が返らない場合は timeout を返し clean にしない', async () => {
    const port = await startMockClamd(() => {
      // 応答せず時間切れを発生させる
    });
    const client = createSocketClamdClient({ kind: 'tcp', host: '127.0.0.1', port });
    expect(await client.scanBuffer(makeSyntheticPng(), 150)).toEqual({ status: 'timeout' });
  });

  test('clamd が ERROR を返した場合は error にする', async () => {
    const port = await startMockClamd((_payload, reply) => {
      reply('stream: Corrupt file ERROR');
    });
    const client = createSocketClamdClient({ kind: 'tcp', host: '127.0.0.1', port });
    expect(await client.scanBuffer(makeSyntheticPng(), 2000)).toEqual({
      status: 'error',
      reason: 'clamd_unexpected_response',
    });
  });
});
