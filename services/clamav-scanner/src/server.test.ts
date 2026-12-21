import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, test } from 'vitest';
import type { ClamdClient, ClamdScanResult, ClamdVersionResult } from './clamd-client.js';
import type { DefinitionChecker, DefinitionFreshnessResult } from './definitions.js';
import { createJsonLogger } from './logger.js';
import type { DefinitionSyncState } from './reloader.js';
import { createScannerServer } from './server.js';
import { verifyImageIntegrityAsync } from './image-check.js';
import {
  getLossyVp8DctByteLength,
  makeCorruptedGifLzw,
  makeCorruptedImage,
  makeCorruptedJpeg,
  makeCorruptedVp8HeaderWebp,
  makeCorruptedVp8lWebp,
  makeDuplicateSimpleSymbolVp8lWebp,
  makeEicarBytes,
  makeExcessiveHuffmanGroupsVp8lWebp,
  makeExcessiveTreeNodesVp8lWebp,
  makeHeaderOnlyGif,
  makeHeaderOnlyHeic,
  makeHeaderOnlyWebp,
  makeMultiFramePixelBombWebp,
  makeOversizedDimensionVp8lWebp,
  makeReversedMetaSymbolsVp8lWebp,
  makeSyntheticCwebpLossy64x48Webp,
  makeSyntheticGif,
  makeSyntheticJpeg,
  makeSyntheticLossy16x16Webp,
  makeSyntheticLossyCompressedAlphWebp,
  makeSyntheticLossyRawAlphWebp,
  makeSyntheticLossyVp8Webp,
  makeSyntheticMultiPixelWebp,
  makeSyntheticPng,
  makeSyntheticWebp,
  makeTruncatedDctLossyVp8Webp,
  makeVp8xOnlyWebp,
} from './test-fixtures.js';

const TEST_TOKEN = 'synthetic-bearer-token-for-unit-test-only-0123456789';
const DEFAULT_BUNDLE_ID = 'm63-d27500-b339-0123456789ab';
const runningServers: Server[] = [];

async function bootTestServer(overrides?: {
  clamdResult?: (bytes: Uint8Array) => Promise<ClamdScanResult> | ClamdScanResult;
  ping?: boolean;
  clamdVersion?: ClamdVersionResult;
  loadedBundleId?: string | null;
  definitions?: DefinitionFreshnessResult;
  syncState?: () => DefinitionSyncState;
  maxBytes?: number;
  logLines?: string[];
}): Promise<{ baseUrl: string; logLines: string[] }> {
  const logLines = overrides?.logLines ?? [];
  const eicar = Buffer.from(makeEicarBytes());
  const loadedBundleId = overrides?.loadedBundleId === undefined ? DEFAULT_BUNDLE_ID : overrides.loadedBundleId;
  const clamd: ClamdClient = {
    ping: async () => overrides?.ping ?? true,
    version: async () =>
      overrides?.clamdVersion ?? {
        ok: true,
        engineVersion: '1.4.6',
        dailyVersion: 27500,
        issuedAtMs: Date.now() - 600_000,
      },
    reload: async () => true,
    probeCanary: async (bundleId) => loadedBundleId !== null && bundleId === loadedBundleId,
    scanBuffer: async (bytes) => {
      if (overrides?.clamdResult) return overrides.clamdResult(bytes);
      return Buffer.from(bytes).includes(eicar)
        ? { status: 'infected', signature: 'Eicar-Test-Signature' }
        : { status: 'clean' };
    },
  };
  const definitions: DefinitionChecker = {
    check: async () =>
      overrides?.definitions ?? {
        fresh: true,
        issuedAtMs: Date.now() - 600_000,
        ageSeconds: 600,
        mainVersion: 63,
        dailyVersion: 27500,
        bytecodeVersion: 339,
        bundleId: DEFAULT_BUNDLE_ID,
      },
  };
  const server = createScannerServer({
    bearerToken: TEST_TOKEN,
    clamd,
    definitions,
    syncStatus: overrides?.syncState ? { getSyncState: overrides.syncState } : undefined,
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
  test('完全な合成 PNG・JPEG・GIF・WebP を clean として返す', async () => {
    const { baseUrl } = await bootTestServer();

    for (const sample of [
      { bytes: makeSyntheticPng(), mime: 'image/png', name: 'sample.png' },
      { bytes: makeSyntheticJpeg(), mime: 'image/jpeg', name: 'sample.jpg' },
      { bytes: makeSyntheticGif(), mime: 'image/gif', name: 'sample.gif' },
      { bytes: makeSyntheticWebp(), mime: 'image/webp', name: 'sample.webp' },
      { bytes: makeSyntheticMultiPixelWebp(), mime: 'image/webp', name: 'multi.webp' },
      { bytes: makeDuplicateSimpleSymbolVp8lWebp(), mime: 'image/webp', name: 'dup-simple.webp' },
      { bytes: makeReversedMetaSymbolsVp8lWebp(), mime: 'image/webp', name: 'rev-meta.webp' },
      { bytes: makeSyntheticLossyVp8Webp(), mime: 'image/webp', name: 'lossy-4x3.webp' },
      { bytes: makeSyntheticLossy16x16Webp(), mime: 'image/webp', name: 'lossy-16x16.webp' },
      { bytes: makeSyntheticCwebpLossy64x48Webp(), mime: 'image/webp', name: 'lossy-cwebp-64x48.webp' },
      { bytes: makeSyntheticLossyRawAlphWebp(), mime: 'image/webp', name: 'lossy-alph-raw.webp' },
      { bytes: makeSyntheticLossyCompressedAlphWebp(), mime: 'image/webp', name: 'lossy-alph-vp8l.webp' },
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
      clamdResult: () => ({ status: 'infected', signature: 'Heuristics.Limits.Exceeded.MaxScanSize' }),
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

  test('本体が無いヘッダーだけの GIF・WebP や壊れた PNG・JPEG は 422 にし clean にしない', async () => {
    const { baseUrl } = await bootTestServer({
      clamdResult: () => ({ status: 'clean' }),
    });

    for (const broken of [
      { bytes: makeCorruptedImage(), mime: 'image/png', name: 'broken.png' },
      { bytes: makeCorruptedJpeg(), mime: 'image/jpeg', name: 'broken.jpg' },
      { bytes: makeHeaderOnlyGif(), mime: 'image/gif', name: 'header-only.gif' },
      { bytes: makeCorruptedGifLzw(), mime: 'image/gif', name: 'corrupted-lzw.gif' },
      { bytes: makeHeaderOnlyWebp(), mime: 'image/webp', name: 'header-only.webp' },
      { bytes: makeVp8xOnlyWebp(), mime: 'image/webp', name: 'vp8x-only.webp' },
      { bytes: makeCorruptedVp8lWebp(), mime: 'image/webp', name: 'truncated-26b-vp8l.webp' },
      { bytes: makeCorruptedVp8HeaderWebp(), mime: 'image/webp', name: 'broken-vp8-header.webp' },
      { bytes: makeTruncatedDctLossyVp8Webp(makeSyntheticCwebpLossy64x48Webp(), 1), mime: 'image/webp', name: 'truncated-dct-1b.webp' },
      {
        bytes: makeTruncatedDctLossyVp8Webp(
          makeSyntheticCwebpLossy64x48Webp(),
          Math.floor(getLossyVp8DctByteLength(makeSyntheticCwebpLossy64x48Webp()) / 2),
        ),
        mime: 'image/webp',
        name: 'truncated-dct-half.webp',
      },
      {
        bytes: makeTruncatedDctLossyVp8Webp(makeSyntheticLossyCompressedAlphWebp(), 1),
        mime: 'image/webp',
        name: 'truncated-alph-dct-1b.webp',
      },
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

  test('構造検証に対応しない HEIC は 415 で拒否し clean にしない', async () => {
    const { baseUrl } = await bootTestServer({
      clamdResult: () => ({ status: 'clean' }),
    });

    for (const unsupported of [
      { bytes: makeHeaderOnlyHeic(), mime: 'image/heic', name: 'header-only.heic' },
    ]) {
      const res = await fetch(`${baseUrl}/scan`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_TOKEN}`,
          'content-type': unsupported.mime,
          'x-file-scan-mime': unsupported.mime,
          'x-file-scan-filename': unsupported.name,
          'x-file-scan-size': String(unsupported.bytes.byteLength),
        },
        body: Buffer.from(unsupported.bytes),
      });
      expect(res.status).toBe(415);
      expect(await res.json()).toEqual({ error: 'unsupported_image_format' });
    }
  });

  test('過大寸法・多フレーム累積画素・過剰ハフマン符号表の細工 WebP は 413 で短時間に拒否し、隔離ワーカー停滞時もイベントループを塞がず中断する', async () => {
    const { baseUrl } = await bootTestServer({
      clamdResult: () => ({ status: 'clean' }),
    });

    const started = performance.now();
    for (const [idx, crafted] of [
      makeOversizedDimensionVp8lWebp(),
      makeMultiFramePixelBombWebp(4096, 4096, 16),
      makeExcessiveHuffmanGroupsVp8lWebp(1024),
      makeExcessiveTreeNodesVp8lWebp(160),
    ].entries()) {
      const res = await fetch(`${baseUrl}/scan`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_TOKEN}`,
          'content-type': 'image/webp',
          'x-file-scan-mime': 'image/webp',
          'x-file-scan-filename': `crafted-${idx}.webp`,
          'x-file-scan-size': String(crafted.byteLength),
        },
        body: Buffer.from(crafted),
      });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: 'image_limits_exceeded' });
    }
    expect(performance.now() - started).toBeLessThan(1_000);

    // 隔離ワーカーが同期ブロック中でも healthz は即座に 200 を返し、期限超過した scan は強制中断で 413 になる
    const timeoutServer = createScannerServer({
      bearerToken: TEST_TOKEN,
      clamd: {
        ping: async () => true,
        version: async () => ({
          ok: true,
          engineVersion: '1.4.6',
          dailyVersion: 27500,
          issuedAtMs: Date.now() - 600_000,
        }),
        reload: async () => true,
        probeCanary: async (bundleId) => bundleId === DEFAULT_BUNDLE_ID,
        scanBuffer: async () => ({ status: 'clean' }),
      },
      definitions: {
        check: async () => ({
          fresh: true,
          issuedAtMs: Date.now() - 600_000,
          ageSeconds: 600,
          mainVersion: 63,
          dailyVersion: 27500,
          bytecodeVersion: 339,
          bundleId: DEFAULT_BUNDLE_ID,
        }),
      },
      imageIntegrityChecker: (bytes, mime) =>
        verifyImageIntegrityAsync(bytes, mime, { timeoutMs: 80, _simulateWorkerBlockMs: 5_000 }),
      logger: createJsonLogger(() => {}),
    });
    runningServers.push(timeoutServer);
    await new Promise<void>((resolve) => timeoutServer.listen(0, '127.0.0.1', resolve));
    const { port } = timeoutServer.address() as AddressInfo;
    const png = makeSyntheticPng();

    const t0 = performance.now();
    const scanPromise = fetch(`http://127.0.0.1:${port}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-filename': 'slow.png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(healthRes.status).toBe(200);
    const scanRes = await scanPromise;
    expect(scanRes.status).toBe(413);
    expect(await scanRes.json()).toEqual({ error: 'image_limits_exceeded' });
    expect(performance.now() - t0).toBeLessThan(1_000);
  });

  test('daily 版が一致しても main・bytecode を含む一式（canary）が一致しない間は 503 にする', async () => {
    const { baseUrl } = await bootTestServer({
      definitions: {
        fresh: true,
        issuedAtMs: Date.now() - 300_000,
        ageSeconds: 300,
        mainVersion: 63,
        dailyVersion: 27500,
        bytecodeVersion: 339,
        bundleId: 'm63-d27500-b339-aaaaaaaaaaaa',
      },
      clamdVersion: {
        ok: true,
        engineVersion: '1.4.6',
        dailyVersion: 27500,
        issuedAtMs: Date.now() - 300_000,
      },
      loadedBundleId: 'm62-d27500-b339-bbbbbbbbbbbb',
    });
    const png = makeSyntheticPng();

    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'definitions_bundle_mismatch',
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
    expect(await res.json()).toEqual({ error: 'definitions_bundle_mismatch' });
  });

  test('ディスク上の daily 版と clamd が読み込んだ版が食い違う間は readyz・scan とも 503 にする', async () => {
    const { baseUrl } = await bootTestServer({
      definitions: {
        fresh: true,
        issuedAtMs: Date.now() - 300_000,
        ageSeconds: 300,
        mainVersion: 63,
        dailyVersion: 27520,
        bytecodeVersion: 339,
        bundleId: 'm63-d27520-b339-0123456789ab',
      },
      clamdVersion: {
        ok: true,
        engineVersion: '1.4.6',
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
      mainVersion: 63,
      dailyVersion: 27500,
      bytecodeVersion: 339,
    });
  });

  test('ミラー同期失敗が継続している間は旧定義が期限内でも readyz・scan を 503 にし、復旧で 200 に戻る', async () => {
    let state: DefinitionSyncState = { ok: false, generation: 1, reason: 'mirror_source_missing' };
    const { baseUrl } = await bootTestServer({ syncState: () => state });
    const png = makeSyntheticPng();
    const postPng = () =>
      fetch(`${baseUrl}/scan`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_TOKEN}`,
          'content-type': 'image/png',
          'x-file-scan-mime': 'image/png',
          'x-file-scan-size': String(png.byteLength),
        },
        body: Buffer.from(png),
      });

    const failedReady = await fetch(`${baseUrl}/readyz`);
    expect(failedReady.status).toBe(503);
    expect(await failedReady.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'mirror_source_missing',
    });
    const failedScan = await postPng();
    expect(failedScan.status).toBe(503);
    expect(await failedScan.json()).toEqual({ error: 'mirror_source_missing' });

    state = { ok: true, generation: 2, bundleId: DEFAULT_BUNDLE_ID };
    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);
    const recoveredScan = await postPng();
    expect(recoveredScan.status).toBe(200);
    expect(await recoveredScan.json()).toEqual({ verdict: 'clean' });
  });

  test('スキャン実行中に同期失敗が判明した場合、clean 応答直前の再確認で 503（fail-closed）にする', async () => {
    let state: DefinitionSyncState = { ok: true, generation: 1, bundleId: DEFAULT_BUNDLE_ID };
    const { baseUrl } = await bootTestServer({
      syncState: () => state,
      clamdResult: async () => {
        // スキャン開始時は正常だったが、スキャン中に同期失敗へ遷移したケース
        state = { ok: false, generation: 2, reason: 'mirror_checksum_mismatch' };
        return { status: 'clean' };
      },
    });
    const png = makeSyntheticPng();

    const res = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'mirror_checksum_mismatch' });
  });

  test('スキャン実行中に定義版が切り替わった場合、旧定義での結果を clean にせず 503 にする', async () => {
    let activeBundleId = DEFAULT_BUNDLE_ID;
    let activeDaily = 27500;
    const server = createScannerServer({
      bearerToken: TEST_TOKEN,
      clamd: {
        ping: async () => true,
        version: async () => ({
          ok: true,
          engineVersion: '1.4.6',
          dailyVersion: activeDaily,
          issuedAtMs: Date.now() - 600_000,
        }),
        reload: async () => true,
        probeCanary: async (bundleId) => bundleId === activeBundleId,
        scanBuffer: async () => {
          // スキャン実行中に新しい定義版へ切り替わったケース
          activeDaily = 27501;
          activeBundleId = 'm63-d27501-b339-ffffffffffff';
          return { status: 'clean' };
        },
      },
      definitions: {
        check: async () => ({
          fresh: true,
          issuedAtMs: Date.now() - 600_000,
          ageSeconds: 600,
          mainVersion: 63,
          dailyVersion: activeDaily,
          bytecodeVersion: 339,
          bundleId: activeBundleId,
        }),
      },
      syncStatus: {
        getSyncState: () => ({ ok: true, generation: 1, bundleId: activeBundleId }),
      },
      logger: createJsonLogger(() => {}),
    });
    runningServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const png = makeSyntheticPng();

    const res = await fetch(`http://127.0.0.1:${port}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'definitions_changed_during_scan' });
  });

  test('readyz の確認中に新しい同期が始まった・世代が進んだ場合は 200 にせず 503 にする', async () => {
    let mode: 'start_syncing' | 'advance_generation' = 'start_syncing';
    let state: DefinitionSyncState = { ok: true, generation: 1, bundleId: DEFAULT_BUNDLE_ID };

    const server = createScannerServer({
      bearerToken: TEST_TOKEN,
      clamd: {
        ping: async () => {
          if (mode === 'start_syncing') {
            state = { ok: false, generation: 2, reason: 'definitions_syncing' };
          } else {
            state = { ok: true, generation: 3, bundleId: DEFAULT_BUNDLE_ID };
          }
          return true;
        },
        version: async () => ({
          ok: true,
          engineVersion: '1.4.6',
          dailyVersion: 27500,
          issuedAtMs: Date.now() - 600_000,
        }),
        reload: async () => true,
        probeCanary: async (bundleId) => bundleId === DEFAULT_BUNDLE_ID,
        scanBuffer: async () => ({ status: 'clean' }),
      },
      definitions: {
        check: async () => ({
          fresh: true,
          issuedAtMs: Date.now() - 600_000,
          ageSeconds: 600,
          mainVersion: 63,
          dailyVersion: 27500,
          bytecodeVersion: 339,
          bundleId: DEFAULT_BUNDLE_ID,
        }),
      },
      syncStatus: { getSyncState: () => state },
      logger: createJsonLogger(() => {}),
    });
    runningServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    // 確認中に新しい同期が開始されて保留中になったケース
    mode = 'start_syncing';
    state = { ok: true, generation: 1, bundleId: DEFAULT_BUNDLE_ID };
    const r1 = await fetch(`http://127.0.0.1:${port}/readyz`);
    expect(r1.status).toBe(503);
    expect(await r1.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'definitions_syncing',
    });

    // 確認中に新しい同期が開始〜完了して世代だけ進んだケース
    mode = 'advance_generation';
    state = { ok: true, generation: 2, bundleId: DEFAULT_BUNDLE_ID };
    const r2 = await fetch(`http://127.0.0.1:${port}/readyz`);
    expect(r2.status).toBe(503);
    expect(await r2.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'definitions_sync_changed',
    });
  });

  test('scan の応答前再確認中に新しい同期が始まった・世代が進んだ場合は clean にせず 503 にする', async () => {
    let mode: 'start_syncing' | 'advance_generation' = 'start_syncing';
    let state: DefinitionSyncState = { ok: true, generation: 1, bundleId: DEFAULT_BUNDLE_ID };
    let probeCalls = 0;

    const server = createScannerServer({
      bearerToken: TEST_TOKEN,
      clamd: {
        ping: async () => true,
        version: async () => ({
          ok: true,
          engineVersion: '1.4.6',
          dailyVersion: 27500,
          issuedAtMs: Date.now() - 600_000,
        }),
        reload: async () => true,
        probeCanary: async (bundleId) => {
          probeCalls += 1;
          // 1 回目はスキャン前検証、2 回目は clean 応答直前の再確認
          if (probeCalls === 2) {
            if (mode === 'start_syncing') {
              state = { ok: false, generation: state.generation + 1, reason: 'definitions_syncing' };
            } else {
              state = { ok: true, generation: state.generation + 1, bundleId: DEFAULT_BUNDLE_ID };
            }
          }
          return bundleId === DEFAULT_BUNDLE_ID;
        },
        scanBuffer: async () => ({ status: 'clean' }),
      },
      definitions: {
        check: async () => ({
          fresh: true,
          issuedAtMs: Date.now() - 600_000,
          ageSeconds: 600,
          mainVersion: 63,
          dailyVersion: 27500,
          bytecodeVersion: 339,
          bundleId: DEFAULT_BUNDLE_ID,
        }),
      },
      syncStatus: { getSyncState: () => state },
      logger: createJsonLogger(() => {}),
    });
    runningServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const png = makeSyntheticPng();
    const postPng = () =>
      fetch(`http://127.0.0.1:${port}/scan`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_TOKEN}`,
          'content-type': 'image/png',
          'x-file-scan-mime': 'image/png',
          'x-file-scan-size': String(png.byteLength),
        },
        body: Buffer.from(png),
      });

    // 再確認中に同期開始して保留中になったケース
    mode = 'start_syncing';
    probeCalls = 0;
    state = { ok: true, generation: 1, bundleId: DEFAULT_BUNDLE_ID };
    const s1 = await postPng();
    expect(s1.status).toBe(503);
    expect(await s1.json()).toEqual({ error: 'definitions_syncing' });

    // 再確認中に同期開始〜完了して世代が変わったケース
    mode = 'advance_generation';
    probeCalls = 0;
    state = { ok: true, generation: 5, bundleId: DEFAULT_BUNDLE_ID };
    const s2 = await postPng();
    expect(s2.status).toBe(503);
    expect(await s2.json()).toEqual({ error: 'definitions_sync_changed' });
  });
});
