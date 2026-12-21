import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildCanaryPayload } from '../src/definitions.js';
import {
  makeCorruptedGifLzw,
  makeCorruptedImage,
  makeCorruptedJpeg,
  makeCorruptedVp8HeaderWebp,
  makeCorruptedVp8lWebp,
  makeDuplicateSimpleSymbolVp8lWebp,
  makeEicarBytes,
  makeHeaderOnlyGif,
  makeHeaderOnlyHeic,
  makeHeaderOnlyWebp,
  makeOversizedDimensionVp8lWebp,
  makeReversedMetaSymbolsVp8lWebp,
  makeSyntheticCwebpLossy64x48Webp,
  makeSyntheticGif,
  makeSyntheticJpeg,
  makeSyntheticLossyCompressedAlphWebp,
  makeSyntheticLossyVp8Webp,
  makeSyntheticMultiPixelGif,
  makeSyntheticMultiPixelWebp,
  makeSyntheticPng,
  makeSyntheticWebp,
  makeTruncatedDctLossyVp8Webp,
  makeVp8xOnlyWebp,
} from '../src/test-fixtures.js';

function isDockerDaemonAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

const hasDocker = isDockerDaemonAvailable();

describe.skipIf(!hasDocker)('実 ClamAV（Docker）結合試験（合成データのみ）', () => {
  const serviceDir = resolve(import.meta.dirname, '..');
  const suffix = `${process.pid}-${Date.now()}`;
  const imageTag = `clamav-scanner-itest:${suffix}`;
  const volumeName = `clamav-itest-mirror-${suffix}`;
  const lateVolumeName = `clamav-itest-late-mirror-${suffix}`;
  const scannerName = `clamav-itest-scanner-${suffix}`;
  const emptyName = `clamav-itest-empty-${suffix}`;
  const lateName = `clamav-itest-late-${suffix}`;
  const scannerPort = 18180;
  const emptyPort = 18181;
  const latePort = 18182;
  const token = randomBytes(24).toString('hex');
  const baseUrl = `http://127.0.0.1:${scannerPort}`;
  const emptyUrl = `http://127.0.0.1:${emptyPort}`;
  const lateUrl = `http://127.0.0.1:${latePort}`;

  const docker = (args: string[], timeoutMs = 240_000): string =>
    execFileSync('docker', args, { encoding: 'utf8', timeout: timeoutMs }).trim();

  async function waitForStatus(url: string, expectedStatus: number, maxWaitMs: number): Promise<string> {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(url);
        const text = await res.text();
        if (res.status === expectedStatus) return text;
      } catch {
        // 起動待ち
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`Timed out waiting for ${url} to return ${expectedStatus}`);
  }

  async function waitForJsonCondition(
    url: string,
    predicate: (status: number, body: Record<string, unknown>) => boolean,
    maxWaitMs: number,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const deadline = Date.now() + maxWaitMs;
    let lastStatus = 0;
    let lastBody: Record<string, unknown> = {};
    while (Date.now() < deadline) {
      try {
        const res = await fetch(url);
        const body = (await res.json()) as Record<string, unknown>;
        lastStatus = res.status;
        lastBody = body;
        if (predicate(res.status, body)) {
          return { status: res.status, body };
        }
      } catch {
        // 再試行待ち
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(
      `Timed out waiting for condition on ${url} (lastStatus=${lastStatus}, lastBody=${JSON.stringify(lastBody)})`,
    );
  }

  async function postScan(
    bytes: Uint8Array,
    opts?: {
      mime?: string;
      filename?: string;
      declaredSize?: number;
      auth?: string | null;
      query?: string;
      targetUrl?: string;
    },
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const mime = opts?.mime ?? 'image/png';
    const headers: Record<string, string> = {
      'content-type': mime,
      'x-file-scan-mime': mime,
      'x-file-scan-filename': encodeURIComponent(opts?.filename ?? 'synthetic-secret-name.png'),
      'x-file-scan-size': String(opts?.declaredSize ?? bytes.byteLength),
    };
    if (opts?.auth !== null) {
      headers.authorization = opts?.auth ?? `Bearer ${token}`;
    }
    const endpoint = `${opts?.targetUrl ?? baseUrl}/scan${opts?.query ? `?${opts.query}` : ''}`;
    const res = await fetch(endpoint, { method: 'POST', headers, body: Buffer.from(bytes) });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  beforeAll(async () => {
    docker(['build', '-t', imageTag, serviceDir]);
    docker(['volume', 'create', volumeName]);
    docker(['volume', 'create', lateVolumeName]);
    docker([
      'run', '--rm', '--user', 'root', '--entrypoint', '/bin/sh',
      '-v', `${volumeName}:/mirror`,
      '-v', `${lateVolumeName}:/late-mirror`,
      imageTag, '-c', 'chown -R clamav:clamav /mirror /late-mirror',
    ]);
    docker([
      'run', '--rm',
      '-e', 'SCANNER_MODE=updater',
      '-e', 'MIRROR_TARGET_DIR=/mirror',
      '-v', `${volumeName}:/mirror`,
      imageTag,
    ]);
    docker([
      'run', '-d', '--rm', '--name', scannerName,
      '-p', `${scannerPort}:8080`,
      '-e', 'SCANNER_MODE=scanner',
      '-e', `SCANNER_BEARER_TOKEN=${token}`,
      '-e', 'MIRROR_SOURCE_DIR=/mirror',
      '-e', 'DEFINITION_SYNC_INTERVAL_MS=2000',
      '-v', `${volumeName}:/mirror:ro`,
      imageTag,
    ]);
    docker([
      'run', '-d', '--rm', '--name', emptyName,
      '-p', `${emptyPort}:8080`,
      '-e', 'SCANNER_MODE=scanner',
      '-e', `SCANNER_BEARER_TOKEN=${token}`,
      imageTag,
    ]);
    docker([
      'run', '-d', '--rm', '--name', lateName,
      '-p', `${latePort}:8080`,
      '-e', 'SCANNER_MODE=scanner',
      '-e', `SCANNER_BEARER_TOKEN=${token}`,
      '-e', 'MIRROR_SOURCE_DIR=/mirror',
      '-e', 'DEFINITION_SYNC_INTERVAL_MS=2000',
      '-v', `${lateVolumeName}:/mirror:ro`,
      imageTag,
    ]);
    await waitForStatus(`${baseUrl}/readyz`, 200, 90_000);
    await waitForStatus(`${emptyUrl}/healthz`, 200, 15_000);
    await waitForStatus(`${lateUrl}/healthz`, 200, 15_000);
  });

  afterAll(() => {
    for (const name of [scannerName, emptyName, lateName]) {
      try {
        execFileSync('docker', ['stop', name], { stdio: 'ignore', timeout: 30_000 });
      } catch {
        // 既に停止済みなら無視
      }
    }
    for (const vol of [volumeName, lateVolumeName]) {
      try {
        execFileSync('docker', ['volume', 'rm', vol], { stdio: 'ignore', timeout: 30_000 });
      } catch {
        // 既に削除済みなら無視
      }
    }
    try {
      execFileSync('docker', ['rmi', imageTag], { stdio: 'ignore', timeout: 30_000 });
    } catch {
      // 既に削除済みなら無視
    }
  });

  test('healthz と readyz が main・daily・bytecode 一式の読み込み完了を返す', async () => {
    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });

    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(200);
    const body = (await ready.json()) as Record<string, unknown>;
    expect(body.status).toBe('ready');
    expect(typeof body.mainVersion).toBe('number');
    expect(typeof body.dailyVersion).toBe('number');
    expect(typeof body.bytecodeVersion).toBe('number');
  });

  test('完全な合成 PNG・JPEG・GIF・WebP を clean と判定する', async () => {
    for (const sample of [
      { bytes: makeSyntheticPng(), mime: 'image/png', query: 'secretQuery=mustNotAppear' },
      { bytes: makeSyntheticJpeg(), mime: 'image/jpeg' },
      { bytes: makeSyntheticGif(), mime: 'image/gif' },
      { bytes: makeSyntheticMultiPixelGif(), mime: 'image/gif' },
      { bytes: makeSyntheticWebp(), mime: 'image/webp' },
      { bytes: makeSyntheticMultiPixelWebp(), mime: 'image/webp' },
      { bytes: makeDuplicateSimpleSymbolVp8lWebp(), mime: 'image/webp' },
      { bytes: makeReversedMetaSymbolsVp8lWebp(), mime: 'image/webp' },
      { bytes: makeSyntheticLossyVp8Webp(), mime: 'image/webp' },
      { bytes: makeSyntheticCwebpLossy64x48Webp(), mime: 'image/webp' },
      { bytes: makeSyntheticLossyCompressedAlphWebp(), mime: 'image/webp' },
    ]) {
      const res = await postScan(sample.bytes, { mime: sample.mime, query: sample.query });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ verdict: 'clean' });
    }
  });

  test('EICAR 試験文字列を画像 MIME・バイナリ MIME のどちらでも quarantined と判定する', async () => {
    const eicar = makeEicarBytes();
    for (const mime of ['image/png', 'application/octet-stream']) {
      const res = await postScan(eicar, { mime });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ verdict: 'quarantined' });
    }
  });

  test('ヘッダーだけの GIF・WebP や壊れた PNG・JPEG・LZW 破損 GIF は 422、HEIC は 415 にし clean にしない', async () => {
    for (const broken of [
      { bytes: makeCorruptedImage(), mime: 'image/png' },
      { bytes: makeCorruptedJpeg(), mime: 'image/jpeg' },
      { bytes: makeHeaderOnlyGif(), mime: 'image/gif' },
      { bytes: makeCorruptedGifLzw(), mime: 'image/gif' },
      { bytes: makeHeaderOnlyWebp(), mime: 'image/webp' },
      { bytes: makeVp8xOnlyWebp(), mime: 'image/webp' },
      { bytes: makeCorruptedVp8lWebp(), mime: 'image/webp' },
      { bytes: makeCorruptedVp8HeaderWebp(), mime: 'image/webp' },
      { bytes: makeTruncatedDctLossyVp8Webp(makeSyntheticCwebpLossy64x48Webp(), 1), mime: 'image/webp' },
    ]) {
      const res = await postScan(broken.bytes, { mime: broken.mime });
      expect(res.status).toBe(422);
      expect(res.json).toEqual({ error: 'corrupted_image' });
    }

    const heic = await postScan(makeHeaderOnlyHeic(), { mime: 'image/heic' });
    expect(heic.status).toBe(415);
    expect(heic.json).toEqual({ error: 'unsupported_image_format' });

    const oversizedWebp = await postScan(makeOversizedDimensionVp8lWebp(), { mime: 'image/webp' });
    expect(oversizedWebp.status).toBe(413);
    expect(oversizedWebp.json).toEqual({ error: 'image_limits_exceeded' });
  });

  test('認証なし・誤り・サイズ不一致・HTTP 上限超えを拒否する', async () => {
    const png = makeSyntheticPng();
    expect((await postScan(png, { auth: null })).status).toBe(401);
    expect((await postScan(png, { auth: 'Bearer wrong-token' })).status).toBe(401);
    expect((await postScan(png, { declaredSize: png.byteLength + 10 })).status).toBe(400);

    const oversized = new Uint8Array(8 * 1024 * 1024 + 1).fill(0x41);
    const overRes = await postScan(oversized, { mime: 'image/png' });
    expect(overRes.status).toBe(413);
    expect(overRes.json).toEqual({ error: 'payload_too_large' });
  });

  test('AlertExceedsMax により ClamAV 内部上限を超える圧縮データを clean にしない', async () => {
    // 30 MiB の 0 バイト列を gzip 圧縮（約 30 KiB で HTTP 上限内だが展開後 MaxFileSize 9M 超）
    const compressed = gzipSync(Buffer.alloc(30 * 1024 * 1024, 0));
    const res = await postScan(compressed, { mime: 'application/octet-stream' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ verdict: 'quarantined' });
  });

  test('一式不一致（main のみ差し替え）の間は 503 で止め、稼働中の自動同期・再読込で 200 に復帰する', async () => {
    // main.cvd のヘッダー版だけ書き換えて canary 不一致状態を作る（daily 版は同じ）
    docker([
      'exec', scannerName, 'node', '-e',
      [
        'const fs = require("node:fs");',
        'const buf = fs.readFileSync("/var/lib/clamav/main.cvd");',
        'const patched = Buffer.from(buf);',
        'const hdr = patched.subarray(0, 512).toString("ascii").replace(":63:", ":64:");',
        'patched.write(hdr, 0, "ascii");',
        'fs.writeFileSync("/var/lib/clamav/main.cvd", patched);',
        'fs.rmSync("/var/lib/clamav/manifest.json", { force: true });',
      ].join(' '),
    ]);

    const mismatchReady = await fetch(`${baseUrl}/readyz`);
    expect(mismatchReady.status).toBe(503);
    const mismatchBody = (await mismatchReady.json()) as Record<string, unknown>;
    expect(mismatchBody.definitions).toBe('definitions_bundle_mismatch');

    const mismatchScan = await postScan(makeSyntheticPng());
    expect(mismatchScan.status).toBe(503);
    expect(mismatchScan.json).toEqual({ error: 'definitions_bundle_mismatch' });

    // 稼働中の定期同期（2 秒間隔）がミラーから正規一式を再同期＋zRELOAD して復帰することを確認
    await waitForStatus(`${baseUrl}/readyz`, 200, 60_000);
    const recovered = await postScan(makeSyntheticPng());
    expect(recovered.status).toBe(200);
    expect(recovered.json).toEqual({ verdict: 'clean' });
  });

  test('異なる定義ファイル（署名セット v1 → v2）をミラーへ公開すると稼働中サーバーが自動再読込し版と検知結果の両方が切り替わる', async () => {
    const markerV1 = Buffer.from('SYNTHETIC-THREAT-MARKER-V1-20261202', 'ascii');
    const markerV2 = Buffer.from('SYNTHETIC-THREAT-MARKER-V2-20261202', 'ascii');
    const ndbV1 = `SyntheticCustomThreatV1:0:*:${markerV1.toString('hex')}\n`;
    const ndbV2 = `SyntheticCustomThreatV2:0:*:${markerV2.toString('hex')}\n`;

    const publishCustomRelease = (customFileName: string, ndbContent: string): string =>
      docker([
        'run', '--rm', '--entrypoint', 'node',
        '-v', `${volumeName}:/mirror`,
        imageTag, '--input-type=module', '-e',
        [
          'import fs from "node:fs";',
          'import path from "node:path";',
          'import { createJsonLogger } from "/app/dist/logger.js";',
          'import { createDirectoryMirrorPublisher, runDefinitionUpdate } from "/app/dist/updater.js";',
          'const cur = fs.realpathSync("/mirror/current");',
          'const staging = "/tmp/next-release-" + Date.now();',
          'fs.mkdirSync(staging, { recursive: true });',
          'for (const name of fs.readdirSync(cur)) {',
          '  if (/^(?:main|daily|bytecode)\\.(?:cvd|cld)$/.test(name)) {',
          '    fs.copyFileSync(path.join(cur, name), path.join(staging, name));',
          '  }',
          '}',
          `fs.writeFileSync(path.join(staging, ${JSON.stringify(customFileName)}), ${JSON.stringify(ndbContent)}, "utf8");`,
          'const res = await runDefinitionUpdate({',
          '  stagingDir: staging,',
          '  logger: createJsonLogger(() => {}),',
          '  runner: { run: async () => {} },',
          '  publisher: createDirectoryMirrorPublisher("/mirror"),',
          '});',
          'if (!res.ok) { console.error(res); process.exit(1); }',
          'process.stdout.write(res.manifest.releaseId);',
        ].join(' '),
      ]);

    // 第 1 版（公式 CVD 3 点 + custom-rules-v1.ndb）を公開 → 稼働中サーバーへ自動反映
    const v1ReleaseId = publishCustomRelease('custom-rules-v1.ndb', ndbV1);
    const v1Ready = await waitForJsonCondition(
      `${baseUrl}/readyz`,
      (status, body) => status === 200 && body.releaseId === v1ReleaseId,
      90_000,
    );
    const v1BundleId = String(v1Ready.body.bundleId ?? '');
    expect(v1BundleId.length).toBeGreaterThan(0);

    // v1 反映状態：V1 署名は検知（quarantined）、V2 署名は未検知（clean）、v1 canary は検知
    expect((await postScan(markerV1, { mime: 'application/octet-stream' })).json).toEqual({
      verdict: 'quarantined',
    });
    expect((await postScan(markerV2, { mime: 'application/octet-stream' })).json).toEqual({
      verdict: 'clean',
    });
    expect((await postScan(buildCanaryPayload(v1BundleId), { mime: 'application/octet-stream' })).json).toEqual({
      verdict: 'quarantined',
    });

    // 第 2 版（公式 CVD 3 点 + 異なる定義ファイル custom-rules-v2.ndb、旧 v1 は削除）を公開
    const v2ReleaseId = publishCustomRelease('custom-rules-v2.ndb', ndbV2);
    expect(v2ReleaseId).not.toBe(v1ReleaseId);

    const v2Ready = await waitForJsonCondition(
      `${baseUrl}/readyz`,
      (status, body) => status === 200 && body.releaseId === v2ReleaseId,
      90_000,
    );
    const v2BundleId = String(v2Ready.body.bundleId ?? '');
    expect(v2BundleId.length).toBeGreaterThan(0);
    expect(v2BundleId).not.toBe(v1BundleId);

    // v2 反映状態：検知結果が逆転（V2 検知・V1 未検知）、canary も新版へ完全切替
    const v2Hit = await postScan(markerV2, { mime: 'application/octet-stream' });
    expect(v2Hit.status).toBe(200);
    expect(v2Hit.json).toEqual({ verdict: 'quarantined' });

    const v1Retired = await postScan(markerV1, { mime: 'application/octet-stream' });
    expect(v1Retired.status).toBe(200);
    expect(v1Retired.json).toEqual({ verdict: 'clean' });

    const oldCanaryAfter = await postScan(buildCanaryPayload(v1BundleId), {
      mime: 'application/octet-stream',
    });
    expect(oldCanaryAfter.status).toBe(200);
    expect(oldCanaryAfter.json).toEqual({ verdict: 'clean' });

    const newCanaryAfter = await postScan(buildCanaryPayload(v2BundleId), {
      mime: 'application/octet-stream',
    });
    expect(newCanaryAfter.status).toBe(200);
    expect(newCanaryAfter.json).toEqual({ verdict: 'quarantined' });

    // 新版反映後も公式署名の EICAR は quarantined、正常 PNG は clean を維持
    const cleanAfter = await postScan(makeSyntheticPng());
    expect(cleanAfter.status).toBe(200);
    expect(cleanAfter.json).toEqual({ verdict: 'clean' });
    const eicarAfter = await postScan(makeEicarBytes(), { mime: 'application/octet-stream' });
    expect(eicarAfter.status).toBe(200);
    expect(eicarAfter.json).toEqual({ verdict: 'quarantined' });
  });

  test('稼働中にミラー整合性確認が失敗すると旧定義が期限内でも 503 にし、復旧で 200 に戻る', async () => {
    // ミラーの current/manifest.json の sha256 を一時改ざんして整合性失敗を起こす
    docker([
      'run', '--rm', '--entrypoint', 'node',
      '-v', `${volumeName}:/mirror`,
      imageTag, '-e',
      [
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'const cur = fs.realpathSync("/mirror/current");',
        'const mfPath = path.join(cur, "manifest.json");',
        'const orig = fs.readFileSync(mfPath, "utf8");',
        'fs.writeFileSync(path.join(cur, ".manifest.bak"), orig, "utf8");',
        'const parsed = JSON.parse(orig);',
        'const key = Object.keys(parsed.files)[0];',
        'parsed.files[key].sha256 = "0".repeat(64);',
        'fs.writeFileSync(mfPath, JSON.stringify(parsed, null, 2), "utf8");',
      ].join(' '),
    ]);

    try {
      const failedReady = await waitForJsonCondition(
        `${baseUrl}/readyz`,
        (status, body) => status === 503 && body.definitions === 'mirror_checksum_mismatch',
        30_000,
      );
      expect(failedReady.status).toBe(503);

      const failedScan = await postScan(makeSyntheticPng());
      expect(failedScan.status).toBe(503);
      expect(failedScan.json).toEqual({ error: 'mirror_checksum_mismatch' });
    } finally {
      // manifest.json を元に戻してミラーを復旧する
      docker([
        'run', '--rm', '--entrypoint', 'node',
        '-v', `${volumeName}:/mirror`,
        imageTag, '-e',
        [
          'const fs = require("node:fs");',
          'const path = require("node:path");',
          'const cur = fs.realpathSync("/mirror/current");',
          'const bak = path.join(cur, ".manifest.bak");',
          'if (fs.existsSync(bak)) {',
          '  fs.renameSync(bak, path.join(cur, "manifest.json"));',
          '}',
        ].join(' '),
      ]);
    }

    await waitForStatus(`${baseUrl}/readyz`, 200, 30_000);
    const recoveredScan = await postScan(makeSyntheticPng());
    expect(recoveredScan.status).toBe(200);
    expect(recoveredScan.json).toEqual({ verdict: 'clean' });
  });

  test('起動時に定義が無く clamd 未起動でも、後から定義がミラー公開されると clamd を自動起動して 200 に復旧する', async () => {
    // 起動直後は定義無し・clamd 未起動のため readyz・scan とも 503
    expect((await fetch(`${lateUrl}/readyz`)).status).toBe(503);
    expect((await postScan(makeSyntheticPng(), { targetUrl: lateUrl })).status).toBe(503);

    // 正規の定義一式を遅れて lateVolumeName へ公開する
    docker([
      'run', '--rm', '--entrypoint', 'node',
      '-v', `${volumeName}:/src-mirror:ro`,
      '-v', `${lateVolumeName}:/late-mirror`,
      imageTag, '--input-type=module', '-e',
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'import { createDirectoryMirrorPublisher, runDefinitionUpdate } from "/app/dist/updater.js";',
        'const src = fs.realpathSync("/src-mirror/current");',
        'const staging = "/tmp/late-staging-" + Date.now();',
        'fs.mkdirSync(staging, { recursive: true });',
        'for (const name of fs.readdirSync(src)) {',
        '  if (/^(?:main|daily|bytecode)\\.(?:cvd|cld)$/.test(name)) {',
        '    fs.copyFileSync(path.join(src, name), path.join(staging, name));',
        '  }',
        '}',
        'const res = await runDefinitionUpdate({',
        '  stagingDir: staging,',
        '  runner: { run: async () => {} },',
        '  publisher: createDirectoryMirrorPublisher("/late-mirror"),',
        '});',
        'if (!res.ok) { console.error(res); process.exit(1); }',
      ].join(' '),
    ]);

    // 稼働中の lateName コンテナが自動で定義同期 → clamd 起動 → readyz 200 に復旧すること
    await waitForStatus(`${lateUrl}/readyz`, 200, 90_000);
    const lateClean = await postScan(makeSyntheticPng(), { targetUrl: lateUrl });
    expect(lateClean.status).toBe(200);
    expect(lateClean.json).toEqual({ verdict: 'clean' });
    const lateEicar = await postScan(makeEicarBytes(), { mime: 'application/octet-stream', targetUrl: lateUrl });
    expect(lateEicar.status).toBe(200);
    expect(lateEicar.json).toEqual({ verdict: 'quarantined' });
  });

  test('定義が無いコンテナでは readyz・scan ともに 503 になる', async () => {
    const emptyReady = await fetch(`${emptyUrl}/readyz`);
    expect(emptyReady.status).toBe(503);
    const emptyScan = await postScan(makeSyntheticPng(), { targetUrl: emptyUrl });
    expect(emptyScan.status).toBe(503);
  });

  test('コンテナログに認証鍵・ファイル名・URL クエリ・clamd 設定エラーが出ない', () => {
    const logs = docker(['logs', scannerName]);
    expect(logs).not.toContain(token);
    expect(logs).not.toContain('synthetic-secret-name');
    expect(logs).not.toContain('mustNotAppear');
    expect(logs).not.toContain('Parse error');
  });
});
