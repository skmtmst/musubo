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

  test('稼働中の更新が staleLockMs を超えてもハートビートでリースを延長し他者にロックを奪われない', async () => {
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    let activeInCritical = 0;
    let maxConcurrent = 0;

    let notifyAEntered!: () => void;
    const aEntered = new Promise<void>((resolve) => {
      notifyAEntered = resolve;
    });

    const pubA = createDirectoryMirrorPublisher(mirrorDir, {
      staleLockMs: 120,
      heartbeatIntervalMs: 30,
      lockTimeoutMs: 5000,
      onBeforeSwitchCurrent: async () => {
        activeInCritical += 1;
        maxConcurrent = Math.max(maxConcurrent, activeInCritical);
        notifyAEntered();
        // staleLockMs (120ms) より長い 320ms かけても稼働中ならリース延長される
        await new Promise((resolve) => setTimeout(resolve, 320));
        activeInCritical -= 1;
      },
    });
    const pubB = createDirectoryMirrorPublisher(mirrorDir, {
      staleLockMs: 120,
      heartbeatIntervalMs: 30,
      lockTimeoutMs: 5000,
      onBeforeSwitchCurrent: async () => {
        activeInCritical += 1;
        maxConcurrent = Math.max(maxConcurrent, activeInCritical);
        await new Promise((resolve) => setTimeout(resolve, 20));
        activeInCritical -= 1;
      },
    });

    const stagingA = await makeTempDir();
    const stagingB = await makeTempDir();

    const taskA = runDefinitionUpdate({
      stagingDir: stagingA,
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
      publisher: pubA,
    });

    await aEntered;
    const taskB = runDefinitionUpdate({
      stagingDir: stagingB,
      now: () => (nowSeconds + 10) * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 500,
            mainVersion: 63,
            dailyVersion: 27511,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: pubB,
    });

    const [resA, resB] = await Promise.all([taskA, taskB]);
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
    expect(maxConcurrent).toBe(1);

    const active = JSON.parse(
      await readFile(join(mirrorDir, 'current', 'manifest.json'), 'utf8'),
    ) as { dailyVersion: number };
    expect(active.dailyVersion).toBe(27511);
  });

  test('長時間停止でロックが失効し他者が取得した後に旧所有者が復帰しても、公開を中止し他者のロックを削除しない', async () => {
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    const lockDir = join(mirrorDir, '.publish.lock.d');

    let notifyAStopped!: () => void;
    const aStopped = new Promise<void>((resolve) => {
      notifyAStopped = resolve;
    });
    let resumeA!: () => void;
    const waitResumeA = new Promise<void>((resolve) => {
      resumeA = resolve;
    });

    let bOwnerId = '';
    let notifyBAcquired!: () => void;
    const bAcquired = new Promise<void>((resolve) => {
      notifyBAcquired = resolve;
    });
    let resumeB!: () => void;
    const waitResumeB = new Promise<void>((resolve) => {
      resumeB = resolve;
    });

    const pubA = createDirectoryMirrorPublisher(mirrorDir, {
      staleLockMs: 120,
      heartbeatIntervalMs: 30,
      lockTimeoutMs: 5000,
      onBeforeSwitchCurrent: async ({ stopHeartbeat }) => {
        // 長時間停止（ハートビート停止）を模擬する
        stopHeartbeat();
        notifyAStopped();
        await waitResumeA;
      },
    });
    const pubB = createDirectoryMirrorPublisher(mirrorDir, {
      staleLockMs: 300,
      heartbeatIntervalMs: 50,
      lockTimeoutMs: 5000,
      onBeforeSwitchCurrent: async ({ ownerId }) => {
        bOwnerId = ownerId;
        notifyBAcquired();
        await waitResumeB;
      },
    });

    const stagingA = await makeTempDir();
    const stagingB = await makeTempDir();

    const taskA = runDefinitionUpdate({
      stagingDir: stagingA,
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
      publisher: pubA,
    });

    await aStopped;
    // A のリース（120ms）が失効するのを待ってから B を起動する
    await new Promise((resolve) => setTimeout(resolve, 180));

    const taskB = runDefinitionUpdate({
      stagingDir: stagingB,
      now: () => (nowSeconds + 20) * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 400,
            mainVersion: 63,
            dailyVersion: 27520,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: pubB,
    });

    await bAcquired;
    expect(bOwnerId.length).toBeGreaterThan(0);

    // B がロックを保持して処理中のタイミングで、停止していた A を復帰させる
    resumeA();
    const resA = await taskA;
    expect(resA).toEqual({ ok: false, reason: 'publish_lock_lost' });

    // A の finally 解放後でも、B が所有するロックディレクトリと所有ファイルがそのまま残っていること
    const bLockRecord = JSON.parse(
      await readFile(join(lockDir, `owner-${bOwnerId}.json`), 'utf8'),
    ) as { ownerId: string };
    expect(bLockRecord.ownerId).toBe(bOwnerId);

    // B の処理を再開し、最新版 27520 が正しく公開され、完了後にロックディレクトリが片付くこと
    resumeB();
    const resB = await taskB;
    expect(resB.ok).toBe(true);

    const mirrorEntries = await readdir(mirrorDir);
    expect(mirrorEntries).not.toContain('.publish.lock.d');
    expect(mirrorEntries).not.toContain('.publish.lock.meta');

    const active = JSON.parse(
      await readFile(join(mirrorDir, 'current', 'manifest.json'), 'utf8'),
    ) as { dailyVersion: number };
    expect(active.dailyVersion).toBe(27520);
  });

  test('失効ロックを複数更新役が同時に回収し旧所有者が復帰しても同時公開せず最新版へ収束する', async () => {
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    let activePublishers = 0;
    let maxConcurrentAfterReclaim = 0;

    let notifyAStopped!: () => void;
    const aStopped = new Promise<void>((resolve) => {
      notifyAStopped = resolve;
    });
    let resumeA!: () => void;
    const waitResumeA = new Promise<void>((resolve) => {
      resumeA = resolve;
    });

    const pubA = createDirectoryMirrorPublisher(mirrorDir, {
      staleLockMs: 100,
      heartbeatIntervalMs: 25,
      lockTimeoutMs: 5000,
      onBeforeSwitchCurrent: async ({ stopHeartbeat }) => {
        stopHeartbeat();
        notifyAStopped();
        await waitResumeA;
      },
    });
    const makeCompetitorPublisher = () =>
      createDirectoryMirrorPublisher(mirrorDir, {
        staleLockMs: 200,
        heartbeatIntervalMs: 40,
        lockTimeoutMs: 5000,
        onBeforeSwitchCurrent: async () => {
          activePublishers += 1;
          maxConcurrentAfterReclaim = Math.max(maxConcurrentAfterReclaim, activePublishers);
          // 競合中に旧所有者 A を復帰させても他者の排他が破られないこと
          resumeA();
          await new Promise((resolve) => setTimeout(resolve, 60));
          activePublishers -= 1;
        },
      });

    const stagingA = await makeTempDir();
    const stagingB = await makeTempDir();
    const stagingC = await makeTempDir();

    const taskA = runDefinitionUpdate({
      stagingDir: stagingA,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 63,
            dailyVersion: 27530,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: pubA,
    });

    await aStopped;
    await new Promise((resolve) => setTimeout(resolve, 150));

    const taskB = runDefinitionUpdate({
      stagingDir: stagingB,
      now: () => (nowSeconds + 10) * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 500,
            mainVersion: 63,
            dailyVersion: 27531,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: makeCompetitorPublisher(),
    });
    const taskC = runDefinitionUpdate({
      stagingDir: stagingC,
      now: () => (nowSeconds + 20) * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 400,
            mainVersion: 63,
            dailyVersion: 27532,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: makeCompetitorPublisher(),
    });

    const [resA, resB, resC] = await Promise.all([taskA, taskB, taskC]);
    expect(resA).toEqual({ ok: false, reason: 'publish_lock_lost' });
    expect(resB.ok).toBe(true);
    expect(resC.ok).toBe(true);
    expect(maxConcurrentAfterReclaim).toBe(1);

    const active = JSON.parse(
      await readFile(join(mirrorDir, 'current', 'manifest.json'), 'utf8'),
    ) as { dailyVersion: number };
    expect(active.dailyVersion).toBe(27532);
  });

  test('所有権確認直後・current 切替 rename 直前で長時間停止し失効→他者公開→復帰しても current を上書きできない', async () => {
    const mirrorDir = await makeTempDir();
    const nowSeconds = 1_796_200_000;

    let notifyAPausedBeforeRename!: () => void;
    const aPausedBeforeRename = new Promise<void>((resolve) => {
      notifyAPausedBeforeRename = resolve;
    });
    let resumeA!: () => void;
    const waitResumeA = new Promise<void>((resolve) => {
      resumeA = resolve;
    });

    const pubA = createDirectoryMirrorPublisher(mirrorDir, {
      staleLockMs: 100,
      heartbeatIntervalMs: 25,
      lockTimeoutMs: 5000,
      onBeforeFinalCurrentRename: async ({ stopHeartbeat }) => {
        // 最終 assertHeld() 通過後、rename(fencedLinkPath, currentLink) の直前で長時間停止する
        stopHeartbeat();
        notifyAPausedBeforeRename();
        await waitResumeA;
      },
    });
    const pubB = createDirectoryMirrorPublisher(mirrorDir, {
      staleLockMs: 300,
      heartbeatIntervalMs: 50,
      lockTimeoutMs: 5000,
    });

    const stagingA = await makeTempDir();
    const stagingB = await makeTempDir();

    const taskA = runDefinitionUpdate({
      stagingDir: stagingA,
      now: () => nowSeconds * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 600,
            mainVersion: 63,
            dailyVersion: 27540,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: pubA,
    });

    await aPausedBeforeRename;
    // A のリースが失効するのを待つ
    await new Promise((resolve) => setTimeout(resolve, 150));

    // B が失効ロックを回収し、最新版（27541）を公開完了する
    const resB = await runDefinitionUpdate({
      stagingDir: stagingB,
      now: () => (nowSeconds + 20) * 1000,
      logger: createJsonLogger(() => {}),
      runner: {
        run: async (dir) => {
          await writeSyntheticDbDir(dir, {
            mainIssuedAtSeconds: nowSeconds - 86_400,
            dailyIssuedAtSeconds: nowSeconds - 300,
            mainVersion: 63,
            dailyVersion: 27541,
            bytecodeVersion: 339,
          });
        },
      },
      publisher: pubB,
    });
    expect(resB.ok).toBe(true);

    // B 公開完了後に A が復帰してそのまま rename へ進んでも、フェンスリンクが無効化済みのため失敗し current を上書きしない
    resumeA();
    const resA = await taskA;
    expect(resA).toEqual({ ok: false, reason: 'publish_lock_lost' });

    const active = JSON.parse(
      await readFile(join(mirrorDir, 'current', 'manifest.json'), 'utf8'),
    ) as { dailyVersion: number };
    expect(active.dailyVersion).toBe(27541);
  });
});
