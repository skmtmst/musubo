import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { ClamdClient } from './clamd-client.js';
import { createFileSystemDefinitionChecker } from './definitions.js';
import { createJsonLogger } from './logger.js';
import { createDefinitionReloader } from './reloader.js';
import { createScannerServer } from './server.js';
import { makeSyntheticPng, writeSyntheticDbDir } from './test-fixtures.js';
import { createDirectoryMirrorPublisher, runDefinitionUpdate } from './updater.js';

const tempDirs: string[] = [];
const runningServers: Server[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'clamav-reloader-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    runningServers.splice(0).map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('稼働中の定義同期と clamd 再読込', () => {
  test('ミラーに新しい main 版や daily 版が出たら同期し RELOAD 完了まで照合する', async () => {
    const mirrorDir = await makeTempDir();
    const dbDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const publisher = createDirectoryMirrorPublisher(mirrorDir);

    // 1 回目（main 62 / daily 27500 / bytecode 339）
    const s1 = await makeTempDir();
    const r1 = await runDefinitionUpdate({
      stagingDir: s1,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 62,
            dailyVersion: 27500,
            bytecodeVersion: 339,
          });
        },
      },
      publisher,
    });
    expect(r1.ok).toBe(true);

    let loadedDaily = 0;
    let loadedBundle = '';
    let reloadCount = 0;
    const clamd: ClamdClient = {
      ping: async () => true,
      version: async () => ({
        ok: true,
        engineVersion: '1.4.6',
        dailyVersion: loadedDaily,
        issuedAtMs: nowSeconds * 1000,
      }),
      reload: async () => {
        reloadCount += 1;
        const checked = await createFileSystemDefinitionChecker({ dbDir }).check(nowSeconds * 1000);
        if (checked.fresh) {
          loadedDaily = checked.dailyVersion;
          loadedBundle = checked.bundleId;
        }
        return true;
      },
      probeCanary: async (bundleId) => bundleId === loadedBundle,
      scanBuffer: async () => ({ status: 'clean' }),
    };

    const reloader = createDefinitionReloader({
      mirrorSourceDir: mirrorDir,
      dbDir,
      clamd,
      now: () => nowSeconds * 1000,
      pollIntervalMs: 10,
      reloadTimeoutMs: 500,
      logger: createJsonLogger(() => {}),
    });

    const firstSync = await reloader.syncNow();
    expect(firstSync.ok).toBe(true);
    if (firstSync.ok) {
      expect(firstSync.reloaded).toBe(true);
    }
    expect(reloadCount).toBe(1);

    // 2 回目（daily は同じ 27500 のまま main だけ 63 に上がったケース）
    const s2 = await makeTempDir();
    const r2 = await runDefinitionUpdate({
      stagingDir: s2,
      now: () => (nowSeconds + 60) * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 300,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 63,
            dailyVersion: 27500,
            bytecodeVersion: 339,
          });
        },
      },
      publisher,
    });
    expect(r2.ok).toBe(true);

    const secondSync = await reloader.syncNow();
    expect(secondSync.ok).toBe(true);
    if (secondSync.ok && firstSync.ok) {
      expect(secondSync.reloaded).toBe(true);
      expect(secondSync.bundleId).not.toBe(firstSync.bundleId);
    }
    expect(reloadCount).toBe(2);
  });

  test('clamd の再読込が失敗・未完了なら失敗を返し canary 不一致のままにする', async () => {
    const mirrorDir = await makeTempDir();
    const dbDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const s1 = await makeTempDir();
    await runDefinitionUpdate({
      stagingDir: s1,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 63,
            dailyVersion: 27510,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: createDirectoryMirrorPublisher(mirrorDir),
    });

    const clamd: ClamdClient = {
      ping: async () => true,
      version: async () => ({
        ok: true,
        engineVersion: '1.4.6',
        dailyVersion: 27500,
        issuedAtMs: nowSeconds * 1000,
      }),
      reload: async () => true,
      // 再読込が終わらず新しい canary を検出できない
      probeCanary: async () => false,
      scanBuffer: async () => ({ status: 'clean' }),
    };

    const reloader = createDefinitionReloader({
      mirrorSourceDir: mirrorDir,
      dbDir,
      clamd,
      now: () => nowSeconds * 1000,
      pollIntervalMs: 10,
      reloadTimeoutMs: 60,
      logger: createJsonLogger(() => {}),
    });

    const res = await reloader.syncNow();
    expect(res).toEqual({ ok: false, reason: 'clamd_reload_timeout' });
    expect(reloader.getSyncState()).toEqual({
      ok: false,
      generation: 1,
      reason: 'clamd_reload_timeout',
    });
  });

  test('ミラー整合性失敗時は旧定義が期限内でも HTTP を 503 にし、ミラー復旧で 200 に戻る', async () => {
    const mirrorDir = await makeTempDir();
    const dbDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const publisher = createDirectoryMirrorPublisher(mirrorDir);
    const token = 'synthetic-reloader-http-token-0123456789abcdef';

    const s1 = await makeTempDir();
    const r1 = await runDefinitionUpdate({
      stagingDir: s1,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 63,
            dailyVersion: 27500,
            bytecodeVersion: 339,
          });
        },
      },
      publisher,
    });
    expect(r1.ok).toBe(true);

    let loadedDaily = 0;
    let loadedBundle = '';
    const clamd: ClamdClient = {
      ping: async () => true,
      version: async () => ({
        ok: true,
        engineVersion: '1.4.6',
        dailyVersion: loadedDaily,
        issuedAtMs: nowSeconds * 1000,
      }),
      reload: async () => {
        const checked = await createFileSystemDefinitionChecker({ dbDir }).check(nowSeconds * 1000);
        if (checked.fresh) {
          loadedDaily = checked.dailyVersion;
          loadedBundle = checked.bundleId;
        }
        return true;
      },
      probeCanary: async (bundleId) => bundleId === loadedBundle,
      scanBuffer: async () => ({ status: 'clean' }),
    };

    const reloader = createDefinitionReloader({
      mirrorSourceDir: mirrorDir,
      dbDir,
      clamd,
      now: () => nowSeconds * 1000,
      pollIntervalMs: 10,
      reloadTimeoutMs: 500,
      logger: createJsonLogger(() => {}),
    });
    const server = createScannerServer({
      bearerToken: token,
      clamd,
      definitions: createFileSystemDefinitionChecker({ dbDir }),
      syncStatus: reloader,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
    });
    runningServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const png = makeSyntheticPng();
    const postPng = () =>
      fetch(`${baseUrl}/scan`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'image/png',
          'x-file-scan-mime': 'image/png',
          'x-file-scan-size': String(png.byteLength),
        },
        body: Buffer.from(png),
      });

    // 初回同期の完了前は手元の dbDir・clamd が整っていても未同期（503）で止める
    expect(reloader.getSyncState()).toEqual({
      ok: false,
      generation: 0,
      reason: 'definitions_sync_pending',
    });
    const pendingReady = await fetch(`${baseUrl}/readyz`);
    expect(pendingReady.status).toBe(503);
    expect(await pendingReady.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'definitions_sync_pending',
    });
    const pendingScan = await postPng();
    expect(pendingScan.status).toBe(503);
    expect(await pendingScan.json()).toEqual({ error: 'definitions_sync_pending' });

    // 初期同期成功 → readyz・scan とも 200
    expect((await reloader.syncNow()).ok).toBe(true);
    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);
    expect((await postPng()).status).toBe(200);

    // ミラーの manifest.json の sha256 を破損させて整合性失敗を起こす
    const manifestPath = join(mirrorDir, 'current', 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      files: Record<string, { sha256: string; bytes: number }>;
    };
    const brokenManifest = {
      ...manifest,
      files: {
        ...manifest.files,
        'daily.cvd': { ...manifest.files['daily.cvd']!, sha256: '0'.repeat(64) },
      },
    };
    await writeFile(manifestPath, JSON.stringify(brokenManifest), 'utf8');

    const failedSync = await reloader.syncNow();
    expect(failedSync).toEqual({ ok: false, reason: 'mirror_checksum_mismatch' });

    // 手元の dbDir と clamd の旧定義は期限内だが、更新失敗中は必ず 503（fail-closed）
    const failedReady = await fetch(`${baseUrl}/readyz`);
    expect(failedReady.status).toBe(503);
    expect(await failedReady.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'mirror_checksum_mismatch',
    });
    const failedScan = await postPng();
    expect(failedScan.status).toBe(503);
    expect(await failedScan.json()).toEqual({ error: 'mirror_checksum_mismatch' });

    // ミラーへ正常な新版を公開し再同期すると 200 に自動復旧する
    const s2 = await makeTempDir();
    const r2 = await runDefinitionUpdate({
      stagingDir: s2,
      now: () => (nowSeconds + 30) * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 300,
            mainVersion: 63,
            dailyVersion: 27501,
            bytecodeVersion: 339,
          });
        },
      },
      publisher,
    });
    expect(r2.ok).toBe(true);

    const recoveredSync = await reloader.syncNow();
    expect(recoveredSync.ok).toBe(true);
    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);
    const recoveredScan = await postPng();
    expect(recoveredScan.status).toBe(200);
    expect(await recoveredScan.json()).toEqual({ verdict: 'clean' });
  });

  test('起動時に定義が無く clamd 未起動でも、後から定義到着後に clamd を自動起動して 200 に復旧する', async () => {
    const mirrorDir = await makeTempDir();
    const dbDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const publisher = createDirectoryMirrorPublisher(mirrorDir);
    const token = 'synthetic-reloader-autostart-token-0123456789abc';

    let clamdRunning = false;
    let startCalls = 0;
    let loadedDaily = 0;
    let loadedBundle = '';
    const clamd: ClamdClient = {
      ping: async () => clamdRunning,
      version: async () =>
        clamdRunning
          ? { ok: true, engineVersion: '1.4.6', dailyVersion: loadedDaily, issuedAtMs: nowSeconds * 1000 }
          : { ok: false, reason: 'clamd_version_unavailable' },
      reload: async () => {
        if (!clamdRunning) return false;
        const checked = await createFileSystemDefinitionChecker({ dbDir }).check(nowSeconds * 1000);
        if (checked.fresh) {
          loadedDaily = checked.dailyVersion;
          loadedBundle = checked.bundleId;
        }
        return true;
      },
      probeCanary: async (bundleId) => clamdRunning && bundleId === loadedBundle,
      scanBuffer: async () => (clamdRunning ? { status: 'clean' } : { status: 'error', reason: 'clamd_socket_error' }),
    };

    const reloader = createDefinitionReloader({
      mirrorSourceDir: mirrorDir,
      dbDir,
      clamd,
      ensureClamdRunning: async () => {
        startCalls += 1;
        const checked = await createFileSystemDefinitionChecker({ dbDir }).check(nowSeconds * 1000);
        if (!checked.fresh) return false;
        clamdRunning = true;
        loadedDaily = checked.dailyVersion;
        loadedBundle = checked.bundleId;
        return true;
      },
      now: () => nowSeconds * 1000,
      pollIntervalMs: 10,
      reloadTimeoutMs: 500,
      logger: createJsonLogger(() => {}),
    });

    const server = createScannerServer({
      bearerToken: token,
      clamd,
      definitions: createFileSystemDefinitionChecker({ dbDir }),
      syncStatus: reloader,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
    });
    runningServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const png = makeSyntheticPng();

    // 定義欠落時は 503 で clamd も起動しない
    expect((await reloader.syncNow()).ok).toBe(false);
    expect(startCalls).toBe(0);
    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(503);

    // 後からミラーへ定義一式を公開すると、同期直後に clamd を起動して 200 へ復旧する
    const staging = await makeTempDir();
    const published = await runDefinitionUpdate({
      stagingDir: staging,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 63,
            dailyVersion: 27512,
            bytecodeVersion: 339,
          });
        },
      },
      publisher,
    });
    expect(published.ok).toBe(true);

    const synced = await reloader.syncNow();
    expect(synced.ok).toBe(true);
    expect(startCalls).toBe(1);
    expect(clamdRunning).toBe(true);

    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(200);
    const scan = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(scan.status).toBe(200);
    expect(await scan.json()).toEqual({ verdict: 'clean' });
  });

  test('定義切替（RELOAD）中は definitions_reloading で 503 にし、再読込完了で 200 に戻る', async () => {
    const mirrorDir = await makeTempDir();
    const dbDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const publisher = createDirectoryMirrorPublisher(mirrorDir);
    const token = 'synthetic-reloader-reloading-token-0123456789abc';

    const s1 = await makeTempDir();
    await runDefinitionUpdate({
      stagingDir: s1,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 63,
            dailyVersion: 27600,
            bytecodeVersion: 339,
          });
        },
      },
      publisher,
    });

    let loadedDaily = 0;
    let loadedBundle = '';
    let holdSecondReload = false;
    let releaseSecondReload!: () => void;
    const secondReloadHeld = new Promise<void>((resolve) => {
      releaseSecondReload = resolve;
    });
    let notifyReloadEntered!: () => void;
    const reloadEntered = new Promise<void>((resolve) => {
      notifyReloadEntered = resolve;
    });

    const clamd: ClamdClient = {
      ping: async () => true,
      version: async () => ({
        ok: true,
        engineVersion: '1.4.6',
        dailyVersion: loadedDaily,
        issuedAtMs: nowSeconds * 1000,
      }),
      reload: async () => {
        if (holdSecondReload) {
          notifyReloadEntered();
          await secondReloadHeld;
        }
        const checked = await createFileSystemDefinitionChecker({ dbDir }).check(nowSeconds * 1000);
        if (checked.fresh) {
          loadedDaily = checked.dailyVersion;
          loadedBundle = checked.bundleId;
        }
        return true;
      },
      probeCanary: async (bundleId) => bundleId === loadedBundle,
      scanBuffer: async () => ({ status: 'clean' }),
    };

    const reloader = createDefinitionReloader({
      mirrorSourceDir: mirrorDir,
      dbDir,
      clamd,
      now: () => nowSeconds * 1000,
      pollIntervalMs: 10,
      reloadTimeoutMs: 2000,
      logger: createJsonLogger(() => {}),
    });
    const server = createScannerServer({
      bearerToken: token,
      clamd,
      definitions: createFileSystemDefinitionChecker({ dbDir }),
      syncStatus: reloader,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
    });
    runningServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 初回同期完了 → 200
    expect((await reloader.syncNow()).ok).toBe(true);
    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);

    // 新版公開後に RELOAD を途中で止め、切替中は 503 になることを確認
    const s2 = await makeTempDir();
    await runDefinitionUpdate({
      stagingDir: s2,
      now: () => (nowSeconds + 60) * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 300,
            mainVersion: 63,
            dailyVersion: 27601,
            bytecodeVersion: 339,
          });
        },
      },
      publisher,
    });

    holdSecondReload = true;
    const secondSyncPromise = reloader.syncNow();
    await reloadEntered;

    const reloadingReady = await fetch(`${baseUrl}/readyz`);
    expect(reloadingReady.status).toBe(503);
    expect(await reloadingReady.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'definitions_reloading',
    });

    releaseSecondReload();
    expect((await secondSyncPromise).ok).toBe(true);
    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);
  });

  test('同期開始の瞬間（ミラー取得前）に保留 503 へ移り世代が進み、完了で 200 に戻る', async () => {
    const mirrorDir = await makeTempDir();
    const dbDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const publisher = createDirectoryMirrorPublisher(mirrorDir);
    const token = 'synthetic-reloader-syncstart-token-0123456789abc';

    const s1 = await makeTempDir();
    await runDefinitionUpdate({
      stagingDir: s1,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 63,
            dailyVersion: 27700,
            bytecodeVersion: 339,
          });
        },
      },
      publisher,
    });

    let loadedDaily = 0;
    let loadedBundle = '';
    const clamd: ClamdClient = {
      ping: async () => true,
      version: async () => ({
        ok: true,
        engineVersion: '1.4.6',
        dailyVersion: loadedDaily,
        issuedAtMs: nowSeconds * 1000,
      }),
      reload: async () => {
        const checked = await createFileSystemDefinitionChecker({ dbDir }).check(nowSeconds * 1000);
        if (checked.fresh) {
          loadedDaily = checked.dailyVersion;
          loadedBundle = checked.bundleId;
        }
        return true;
      },
      probeCanary: async (bundleId) => bundleId === loadedBundle,
      scanBuffer: async () => ({ status: 'clean' }),
    };

    let holdNextMirrorSync = false;
    let notifyMirrorSyncStarted!: () => void;
    const mirrorSyncStarted = new Promise<void>((resolve) => {
      notifyMirrorSyncStarted = resolve;
    });
    let releaseMirrorSync!: () => void;
    const mirrorSyncReleased = new Promise<void>((resolve) => {
      releaseMirrorSync = resolve;
    });

    const reloader = createDefinitionReloader({
      mirrorSourceDir: mirrorDir,
      dbDir,
      clamd,
      now: () => nowSeconds * 1000,
      pollIntervalMs: 10,
      reloadTimeoutMs: 1000,
      logger: createJsonLogger(() => {}),
      onBeforeSyncMirror: async () => {
        if (holdNextMirrorSync) {
          notifyMirrorSyncStarted();
          await mirrorSyncReleased;
        }
      },
    });
    const server = createScannerServer({
      bearerToken: token,
      clamd,
      definitions: createFileSystemDefinitionChecker({ dbDir }),
      syncStatus: reloader,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
    });
    runningServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const png = makeSyntheticPng();

    // 初回同期成功 → generation=1, readyz/scan とも 200
    expect((await reloader.syncNow()).ok).toBe(true);
    expect(reloader.getSyncState()).toMatchObject({ ok: true, generation: 1 });
    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);

    // 2 回目の同期を開始した瞬間（ミラー読み取り開始前）に保留状態（503）かつ generation=2 になること
    holdNextMirrorSync = true;
    const secondSync = reloader.syncNow();
    expect(reloader.getSyncState()).toEqual({
      ok: false,
      generation: 2,
      reason: 'definitions_syncing',
    });
    await mirrorSyncStarted;

    const readyDuringSync = await fetch(`${baseUrl}/readyz`);
    expect(readyDuringSync.status).toBe(503);
    expect(await readyDuringSync.json()).toEqual({
      status: 'not_ready',
      clamd: 'ok',
      definitions: 'definitions_syncing',
    });

    const scanDuringSync = await fetch(`${baseUrl}/scan`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'image/png',
        'x-file-scan-mime': 'image/png',
        'x-file-scan-size': String(png.byteLength),
      },
      body: Buffer.from(png),
    });
    expect(scanDuringSync.status).toBe(503);
    expect(await scanDuringSync.json()).toEqual({ error: 'definitions_syncing' });

    releaseMirrorSync();
    expect((await secondSync).ok).toBe(true);
    expect(reloader.getSyncState()).toMatchObject({ ok: true, generation: 2 });
    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);
  });
});
