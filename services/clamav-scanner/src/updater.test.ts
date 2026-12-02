import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createJsonLogger } from './logger.js';
import { createDirectoryMirrorPublisher, runDefinitionUpdate } from './updater.js';
import { writeSyntheticDbDir } from './test-fixtures.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'clamav-updater-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('ウイルス定義の更新役', () => {
  test('新しい定義を取得・検証してミラー先へ原子的に公開する', async () => {
    const stagingDir = await makeTempDir();
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const logs: string[] = [];

    const result = await runDefinitionUpdate({
      stagingDir,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger((line) => logs.push(line)),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 1800,
            mainVersion: 62,
            dailyVersion: 27510,
          });
        },
      },
      publisher: createDirectoryMirrorPublisher(mirrorDir),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.dailyVersion).toBe(27510);
      expect(result.manifest.mainVersion).toBe(62);
      expect(Object.keys(result.manifest.files).sort()).toEqual(['daily.cvd', 'main.cvd']);
    }

    const savedManifest = JSON.parse(await readFile(join(mirrorDir, 'manifest.json'), 'utf8')) as {
      dailyVersion: number;
      mainVersion: number;
    };
    expect(savedManifest.dailyVersion).toBe(27510);
    expect(savedManifest.mainVersion).toBe(62);
    expect(logs.some((line) => line.includes('"definitions_updated"'))).toBe(true);
  });

  test('期限切れの定義しか得られない場合はミラー先を上書きせず失敗にする', async () => {
    const stagingDir = await makeTempDir();
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;

    // 既存の正常ミラーを先に置いておく
    await runDefinitionUpdate({
      stagingDir,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 1200,
            mainVersion: 62,
            dailyVersion: 27505,
          });
        },
      },
      publisher: createDirectoryMirrorPublisher(mirrorDir),
    });

    const staleStaging = await makeTempDir();
    const failed = await runDefinitionUpdate({
      stagingDir: staleStaging,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 10 * 86_400,
            dailyIssuedAtSeconds: nowSeconds - 30 * 3600,
            mainVersion: 62,
            dailyVersion: 27400,
          });
        },
      },
      publisher: createDirectoryMirrorPublisher(mirrorDir),
    });

    expect(failed).toEqual({ ok: false, reason: 'definitions_stale' });
    const manifestAfter = JSON.parse(await readFile(join(mirrorDir, 'manifest.json'), 'utf8')) as {
      dailyVersion: number;
    };
    expect(manifestAfter.dailyVersion).toBe(27505);
  });

  test('freshclam が失敗した場合はミラー先を更新しない', async () => {
    const stagingDir = await makeTempDir();
    const mirrorDir = await makeTempDir();

    const failed = await runDefinitionUpdate({
      stagingDir,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async () => {
          throw new Error('upstream unavailable');
        },
      },
      publisher: createDirectoryMirrorPublisher(mirrorDir),
    });

    expect(failed).toEqual({ ok: false, reason: 'freshclam_failed' });
  });
});
