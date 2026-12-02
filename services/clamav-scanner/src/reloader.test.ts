import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { ClamdClient } from './clamd-client.js';
import { createFileSystemDefinitionChecker } from './definitions.js';
import { createJsonLogger } from './logger.js';
import { createDefinitionReloader } from './reloader.js';
import { writeSyntheticDbDir } from './test-fixtures.js';
import { createDirectoryMirrorPublisher, runDefinitionUpdate } from './updater.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'clamav-reloader-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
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
  });
});
