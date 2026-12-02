import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, test } from 'vitest';
import type { ClamdClient, ClamdScanResult, ClamdVersionResult } from './clamd-client.js';
import type { DefinitionChecker, DefinitionFreshnessResult } from './definitions.js';
import { createJsonLogger } from './logger.js';
import { createScannerServer } from './server.js';
import {
  makeCorruptedImage,
  makeCorruptedJpeg,
  makeEicarBytes,
  makeSyntheticJpeg,
  makeSyntheticPng,
} from './test-fixtures.js';

const TEST_TOKEN = 'synthetic-bearer-token-for-unit-test-only-0123456789';
const runningServers: Server[] = [];

async function bootTestServer(overrides?: {
  clamdResult?: (bytes: Uint8Array) => Promise<ClamdScanResult> | ClamdScanResult;
  ping?: boolean;
  clamdVersion?: ClamdVersionResult;
  definitions?: DefinitionFreshnessResult;
  maxBytes?: number;
  logLines?: string[];
}): Promise<{ baseUrl: string; logLines: string[] }> {
  const logLines = overrides?.logLines ?? [];
  const eicar = Buffer.from(makeEicarBytes());
  const clamd: ClamdClient = {
    ping: async () => overrides?.ping ?? true,
    version: async () =>
      overrides?.clamdVersion ?? {
        ok: true,
        engineVersion: '1.4.2',
        dailyVersion: 27500,
        issuedAtMs: Date.now() - 600_000,
      },
    scanBuffer: async (bytes) => {
      if (overrides?.clamdResult) return overrides.clamdResult(bytes);
      return Buffer.from(bytes).includes(eicar) ? { status: 'infected' } : { status: 'clean' };
    },
  };
  const definitions: DefinitionChecker = {
    check: async () =>
      overrides?.definitions ?? {
        fresh: true,
        issuedAtMs: Date.now() - 600_000,
        ageSeconds: 600,
        dailyVersion: 27500,
        mainVersion: 62,
      },
  };
  const server = createScannerServer({
    bearerToken: TEST_TOKEN,
    clamd,
    definitions,
    maxBytes: overrides?.maxBytes,
    logger: createJsonLogger((line) => logLines.push(line)),
  });
  runningServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}`, logLines };
}

afterEach(async () => {
  await Promise.all(
    runningServers.splice(0).map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe('スキャナー HTTP サーバー', () => {
  test('合成 PNG と合成 JPEG を clean として返す', async () => {
    const { baseUrl } = await bootTestServer();

    for (const sample of [
      { bytes: makeSyntheticPng(), mime: 'image/png', name: 'sample.png' },
      { bytes: makeSyntheticJpeg(), mime: 'image/jpeg', name: 'sample.jpg' },
    ]) {
      const res = await fetch(`${baseUrl}/scan`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_TOKEN}`,
          'content-type': sample.mime,
          'x-file-scan-mime': sample.mime,
          'x-file-scan-filename': encodeURIComponent(sample.name),
          'x-file-scan-size': String(sample.bytes.byteLength),
        },
        body: Buffer.from(sample.bytes),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ verdict: 'clean' });
    }
  });

  test('EICAR 試験文字列は画像 MIME で送られても quarantined として返す', async () => {
    const { baseUrl } = await bootTestServer();
    const eicar = makeEicarBytes();

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'eicar.png',
        'x-file-scan-size': String(eicar.byteLength),
      },
      body: Buffer.from(eicar),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verdict: 'quarantined' });
  });

  test('認証なしまたは誤った鍵は 401 で拒否する', async () => {
    const { baseUrl } = await bootTestServer();
    const png = makeSyntheticPng();

    for (const authHeader of [undefined, 'Bearer wrong-token', `Basic ${TEST_TOKEN}`, 'Bearer ']) {
      const headers: Record<string, string> = {
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'sample.png',
        'x-file-scan-size': String(png.byteLength),
      };
      if (authHeader !== undefined) headers.authorization = authHeader;

      const res = await fetch(`${baseUrl}/scan`, {
        method: 'POST',
        headers,
        body: Buffer.from(png),
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  test('上限を超える大きさのファイルは 413 で拒否し clean にしない', async () => {
    const { baseUrl } = await bootTestServer({ maxBytes: 128 });
    const oversized = new Uint8Array(256).fill(0x41);

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'huge.png',
        'x-file-scan-size': String(oversized.byteLength),
      },
      body: Buffer.from(oversized),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
  });

  test('ClamAV の検査上限超過（AlertExceedsMax）は quarantined にし clean にしない', async () => {
    const { baseUrl } = await bootTestServer({
      clamdResult: () => ({ status: 'infected' }),
    });
    const png = makeSyntheticPng();

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'nested.png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verdict: 'quarantined' });
  });

  test('サイズ申告と実バイト数が一致しない要求は 400 にし clean にしない', async () => {
    const { baseUrl } = await bootTestServer();
    const broken = makeCorruptedImage();

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'broken.png',
        'x-file-scan-size': String(broken.byteLength + 100),
      },
      body: Buffer.from(broken),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'size_mismatch' });
  });

  test('clamd が OK を返しても壊れた PNG・JPEG は 422 にし clean にしない', async () => {
    const { baseUrl } = await bootTestServer({
      clamdResult: () => ({ status: 'clean' }),
    });

    for (const broken of [
      { bytes: makeCorruptedImage(), mime: 'image/png', name: 'broken.png' },
      { bytes: makeCorruptedJpeg(), mime: 'image/jpeg', name: 'broken.jpg' },
    ]) {
      const res = await fetch(`${baseUrl}/scan`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_TOKEN}`,
          'content-type': broken.mime,
          'x-file-scan-mime': broken.mime,
          'x-file-scan-filename': broken.name,
          'x-file-scan-size': String(broken.bytes.byteLength),
        },
        body: Buffer.from(broken.bytes),
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: 'corrupted_image' });
    }
  });

  test('ディスク上の定義版と clamd が読み込んだ版が食い違う間は readyz・scan とも 503 にする', async () => {
    const { baseUrl } = await bootTestServer({
      definitions: {
        fresh: true,
        issuedAtMs: Date.now() - 300_000,
        ageSeconds: 300,
        dailyVersion: 27520,
        mainVersion: 62,
      },
      clamdVersion: {
        ok: true,
        engineVersion: '1.4.2',
        dailyVersion: 27519,
        issuedAtMs: Date.now() - 3600_000,
      },
    });
    const png = makeSyntheticPng();

    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'definitions_version_mismatch',
    });

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'sample.png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'definitions_version_mismatch' });
  });

  test('clamd の VERSION が取得できない場合は readyz・scan とも 503 にする', async () => {
    const { baseUrl } = await bootTestServer({
      clamdVersion: { ok: false, reason: 'clamd_version_unavailable' },
    });
    const png = makeSyntheticPng();

    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(503);

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'sample.png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'clamd_version_unavailable' });
  });

  test('定義が期限切れの場合は 503 で止め readyz も 503 にする', async () => {
    const { baseUrl } = await bootTestServer({
      definitions: { fresh: false, reason: 'definitions_stale', ageSeconds: 90_000 },
    });
    const png = makeSyntheticPng();

    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(503);

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'sample.png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'definitions_stale' });
  });

  test('スキャン時間切れは 504 を返し clean にしない', async () => {
    const { baseUrl } = await bootTestServer({
      clamdResult: () => ({ status: 'timeout' }),
    });
    const png = makeSyntheticPng();

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'sample.png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: 'scan_timeout' });
  });

  test('ログに鍵・ファイル名・URL クエリ・画像本文を一切出力しない', async () => {
    const { baseUrl, logLines } = await bootTestServer();
    const png = makeSyntheticPng();
    const sensitiveFilename = 'customer-pet-secret-name.png';
    const sensitiveQuery = 'token=do-not-log-this-query';

    const res = await fetch(`${baseUrl}/scan?${sensitiveQuery}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': encodeURIComponent(sensitiveFilename),
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(res.status).toBe(200);
    expect(logLines.length).toBeGreaterThan(0);

    const combined = logLines.join('\n');
    expect(combined).not.toContain(TEST_TOKEN);
    expect(combined).not.toContain(sensitiveFilename);
    expect(combined).not.toContain('do-not-log-this-query');
    expect(combined).not.toContain('IHDR');
  });

  test('healthz と readyz が正常時に 200 を返す', async () => {
    const { baseUrl } = await bootTestServer();
    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });

    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      status: 'ready',
      definitionAgeSeconds: 600,
      dailyVersion: 27500,
    });
  });
});
