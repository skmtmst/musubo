import { mkdtemp, readdir, readFile, readlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createFileSystemDefinitionChecker } from './definitions.js';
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
  test('版ごとのディレクトリへ定義一式と manifest をそろえてから current を一度に切り替える', async () => {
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
            mainVersion: 63,
            dailyVersion: 27510,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: createDirectoryMirrorPublisher(mirrorDir),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.dailyVersion).toBe(27510);
      expect(result.manifest.mainVersion).toBe(63);
      expect(result.manifest.bytecodeVersion).toBe(339);
      expect(Object.keys(result.manifest.files).sort()).toEqual(['bytecode.cvd', 'daily.cvd', 'main.cvd']);
      const target = await readlink(join(mirrorDir, 'current'));
      expect(target).toBe(join('releases', result.manifest.releaseId));
    }

    const savedManifest = JSON.parse(
      await readFile(join(mirrorDir, 'current', 'manifest.json'), 'utf8'),
    ) as {
      releaseId: string;
      dailyVersion: number;
      mainVersion: number;
      bytecodeVersion: number;
    };
    expect(savedManifest.dailyVersion).toBe(27510);
    expect(savedManifest.mainVersion).toBe(63);
    expect(savedManifest.bytecodeVersion).toBe(339);
    expect(logs.some((line) => line.includes('"definitions_updated"'))).toBe(true);
  });

  test('期限切れの定義しか得られない場合は current の参照先を切り替えず失敗にする', async () => {
    const stagingDir = await makeTempDir();
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;

    await runDefinitionUpdate({
      stagingDir,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 1200,
            mainVersion: 63,
            dailyVersion: 27505,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: createDirectoryMirrorPublisher(mirrorDir),
    });

    const linkBefore = await readlink(join(mirrorDir, 'current'));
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
            mainVersion: 63,
            dailyVersion: 27400,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: createDirectoryMirrorPublisher(mirrorDir),
    });

    expect(failed).toEqual({ ok: false, reason: 'definitions_stale' });
    expect(await readlink(join(mirrorDir, 'current'))).toBe(linkBefore);
    const manifestAfter = JSON.parse(
      await readFile(join(mirrorDir, 'current', 'manifest.json'), 'utf8'),
    ) as { dailyVersion: number };
    expect(manifestAfter.dailyVersion).toBe(27505);
  });

  test('3 回以上更新しても現行版と直前版だけを残して古い版ディレクトリを整理する', async () => {
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const publisher = createDirectoryMirrorPublisher(mirrorDir, { keepReleases: 2 });

    for (const ver of [27501, 27502, 27503]) {
      const staging = await makeTempDir();
      const res = await runDefinitionUpdate({
        stagingDir: staging,
        now: () => (nowSeconds + ver) * 1000,
        logger: createJsonLogger(() => {}),
        runner: {
          run: async (dir) => {
            await writeSyntheticDbDir(dir, {
              mainIssuedAtSeconds: nowSeconds - 86_400,
              dailyIssuedAtSeconds: nowSeconds - 600,
              mainVersion: 63,
              dailyVersion: ver,
              bytecodeVersion: 339,
            });
          },
        },
        publisher,
      });
      expect(res.ok).toBe(true);
    }

    const releases = await readdir(join(mirrorDir, 'releases'));
    expect(releases.length).toBe(2);
    const active = JSON.parse(
      await readFile(join(mirrorDir, 'current', 'manifest.json'), 'utf8'),
    ) as { dailyVersion: number };
    expect(active.dailyVersion).toBe(27503);
  });

  test('複数の更新役が同時実行しても排他制御で現行版を消さず最新版へ収束する', async () => {
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const publisher = createDirectoryMirrorPublisher(mirrorDir, { keepReleases: 2 });
    const versions = [27501, 27505, 27503, 27502, 27504];

    const results = await Promise.all(
      versions.map(async (ver, idx) => {
        const staging = await makeTempDir();
        return runDefinitionUpdate({
          stagingDir: staging,
          now: () => (nowSeconds + idx * 10) * 1000,
          logger: createJsonLogger(() => {}),
          runner: {
            run: async (dir) => {
              // 実行順序が前後する競合状態を意図的に作る
              await new Promise((resolve) => setTimeout(resolve, (versions.length - idx) * 5));
              await writeSyntheticDbDir(dir, {
                mainIssuedAtSeconds: nowSeconds - 86_400,
                dailyIssuedAtSeconds: nowSeconds - 600,
                mainVersion: 63,
                dailyVersion: ver,
                bytecodeVersion: 339,
              });
            },
          },
          publisher,
        });
      }),
    );

    expect(results.every((r) => r.ok)).toBe(true);

    // 現行リンク先が存在し、全ファイル健全かつ最新版（27505）へ収束していること
    const activeManifest = JSON.parse(
      await readFile(join(mirrorDir, 'current', 'manifest.json'), 'utf8'),
    ) as { dailyVersion: number; mainVersion: number; bytecodeVersion: number };
    expect(activeManifest.dailyVersion).toBe(27505);
    expect(activeManifest.mainVersion).toBe(63);
    expect(activeManifest.bytecodeVersion).toBe(339);

    const check = await createFileSystemDefinitionChecker({ dbDir: join(mirrorDir, 'current') }).check(
      nowSeconds * 1000,
    );
    expect(check.fresh).toBe(true);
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
