import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  createFileSystemDefinitionChecker,
  DEFAULT_MAX_DEFINITION_AGE_SECONDS,
} from './definitions.js';
import { createJsonLogger, type SafeLogger } from './logger.js';

const execFileAsync = promisify(execFile);

export interface DefinitionManifest {
  releaseId: string;
  bundleId: string;
  mainVersion: number;
  dailyVersion: number;
  bytecodeVersion: number;
  dailyIssuedAt: string;
  publishedAt: string;
  files: Record<string, { sha256: string; bytes: number }>;
}

export interface FreshclamRunner {
  run(stagingDir: string): Promise<void>;
}

export interface MirrorPublisher {
  publish(stagingDir: string, fileNames: string[], manifest: DefinitionManifest): Promise<void>;
}

export interface DefinitionUpdateOptions {
  stagingDir: string;
  runner: FreshclamRunner;
  publisher: MirrorPublisher;
  maxAgeSeconds?: number;
  now?: () => number;
  logger?: SafeLogger;
}

export type DefinitionUpdateResult =
  | { ok: true; manifest: DefinitionManifest; ageSeconds: number }
  | { ok: false; reason: string };

const DEFINITION_FILE_PATTERN = /^(?:main|daily|bytecode)\.(?:cvd|cld)$/;

export function createFreshclamCliRunner(options?: { configPath?: string; binary?: string }): FreshclamRunner {
  const binary = options?.binary ?? 'freshclam';
  return {
    async run(stagingDir: string): Promise<void> {
      await mkdir(stagingDir, { recursive: true });
      const generatedConf = join(stagingDir, '.freshclam.staging.conf');
      const configPath = options?.configPath ?? generatedConf;
      if (!options?.configPath) {
        await writeFile(
          generatedConf,
          [
            `DatabaseDirectory ${stagingDir}`,
            'DatabaseMirror database.clamav.net',
            'Foreground true',
            'ConnectTimeout 30',
            'ReceiveTimeout 60',
            '',
          ].join('\n'),
          'utf8',
        );
      }
      const args = [`--datadir=${stagingDir}`, `--config-file=${configPath}`, '--no-dns', '--stdout'];
      try {
        await execFileAsync(binary, args, { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
      } finally {
        if (!options?.configPath) {
          await rm(generatedConf, { force: true });
        }
      }
    },
  };
}

interface PublishLockRecord {
  ownerId: string;
  pid: number;
  acquiredAtMs: number;
  leaseUntilMs: number;
}

interface PublishLockHandle {
  ownerId: string;
  assertHeld(): Promise<void>;
  runIfHeld<T>(action: () => Promise<T>): Promise<T>;
  stopHeartbeat(): void;
  release(): Promise<void>;
}

const META_LOCK_STALE_MS = 10_000;

async function readPublishLockRecord(lockPath: string, fallbackStaleMs: number): Promise<PublishLockRecord | null> {
  try {
    const raw = await readFile(lockPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PublishLockRecord>;
    if (
      typeof parsed.ownerId === 'string'
      && parsed.ownerId.length > 0
      && typeof parsed.leaseUntilMs === 'number'
      && Number.isFinite(parsed.leaseUntilMs)
    ) {
      return {
        ownerId: parsed.ownerId,
        pid: typeof parsed.pid === 'number' ? parsed.pid : 0,
        acquiredAtMs: typeof parsed.acquiredAtMs === 'number' ? parsed.acquiredAtMs : 0,
        leaseUntilMs: parsed.leaseUntilMs,
      };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
  }
  try {
    const info = await stat(lockPath);
    return {
      ownerId: '',
      pid: 0,
      acquiredAtMs: info.mtimeMs,
      leaseUntilMs: info.mtimeMs + fallbackStaleMs,
    };
  } catch {
    return null;
  }
}

async function writeLockRecordAtomic(lockPath: string, record: PublishLockRecord): Promise<void> {
  const tmpPath = `${lockPath}.tmp-${record.ownerId}-${randomBytes(4).toString('hex')}`;
  await writeFile(tmpPath, `${JSON.stringify(record)}\n`, 'utf8');
  try {
    await rename(tmpPath, lockPath);
  } catch (err) {
    await rm(tmpPath, { force: true });
    throw err;
  }
}

async function withLockMetaGuard<T>(
  metaLockPath: string,
  timeoutMs: number,
  action: () => Promise<T>,
): Promise<T> {
  const deadline = Date.now() + Math.max(2000, timeoutMs);
  while (true) {
    try {
      const handle = await open(metaLockPath, 'wx');
      try {
        await handle.writeFile(`${process.pid}:${Date.now()}\n`, 'utf8');
      } finally {
        await handle.close();
      }
      try {
        return await action();
      } finally {
        await rm(metaLockPath, { force: true });
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      try {
        const info = await stat(metaLockPath);
        if (Date.now() - info.mtimeMs > META_LOCK_STALE_MS) {
          await rm(metaLockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error('publish_lock_timeout');
      }
      await new Promise((resolve) => setTimeout(resolve, 5 + Math.floor(Math.random() * 10)));
    }
  }
}

/**
 * 所有者識別子（ownerId）・有効期限（leaseUntilMs）・ハートビートによる自動延長を備えた排他ロック。
 * 稼働中はハートビートでリースを延長するため長時間処理でも奪われず、
 * 停止等で失効して他者へ移った場合は、元の所有者が復帰しても公開を中止し他者のロックを削除しない。
 */
async function acquirePublishLock(
  lockPath: string,
  options: {
    timeoutMs: number;
    staleLockMs: number;
    heartbeatIntervalMs: number;
    now: () => number;
  },
): Promise<PublishLockHandle> {
  const metaLockPath = `${lockPath}.meta`;
  const ownerId = `${process.pid}-${randomBytes(12).toString('hex')}`;
  const deadline = Date.now() + options.timeoutMs;

  while (true) {
    const acquired = await withLockMetaGuard(metaLockPath, options.timeoutMs, async () => {
      const currentTime = options.now();
      const existing = await readPublishLockRecord(lockPath, options.staleLockMs);
      if (existing && currentTime <= existing.leaseUntilMs) {
        return false;
      }
      await writeLockRecordAtomic(lockPath, {
        ownerId,
        pid: process.pid,
        acquiredAtMs: currentTime,
        leaseUntilMs: currentTime + options.staleLockMs,
      });
      return true;
    });

    if (acquired) {
      break;
    }
    if (Date.now() >= deadline) {
      throw new Error('publish_lock_timeout');
    }
    await new Promise((resolve) => setTimeout(resolve, 15 + Math.floor(Math.random() * 20)));
  }

  let released = false;
  let heartbeatStopped = false;
  let renewInFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stopHeartbeat = () => {
    heartbeatStopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const renewOnce = async (): Promise<void> => {
    if (released || heartbeatStopped) return;
    try {
      await withLockMetaGuard(metaLockPath, Math.min(options.timeoutMs, 2000), async () => {
        if (released || heartbeatStopped) return;
        const currentTime = options.now();
        const existing = await readPublishLockRecord(lockPath, options.staleLockMs);
        if (!existing || existing.ownerId !== ownerId || currentTime > existing.leaseUntilMs) {
          stopHeartbeat();
          return;
        }
        await writeLockRecordAtomic(lockPath, {
          ...existing,
          leaseUntilMs: currentTime + options.staleLockMs,
        });
      });
    } catch {
      // 次回のハートビートまたは所有確認で再検証する
    }
  };

  const interval = Math.max(20, Math.min(options.heartbeatIntervalMs, Math.max(20, Math.floor(options.staleLockMs / 3))));
  timer = setInterval(() => {
    if (released || heartbeatStopped || renewInFlight) return;
    renewInFlight = renewOnce().finally(() => {
      renewInFlight = null;
    });
  }, interval);
  timer.unref();

  const verifyHeldUnlocked = async (): Promise<void> => {
    const currentTime = options.now();
    const existing = await readPublishLockRecord(lockPath, options.staleLockMs);
    if (!existing || existing.ownerId !== ownerId || currentTime > existing.leaseUntilMs) {
      stopHeartbeat();
      throw new Error('publish_lock_lost');
    }
  };

  return {
    ownerId,
    stopHeartbeat,
    assertHeld: verifyHeldUnlocked,
    async runIfHeld<T>(action: () => Promise<T>): Promise<T> {
      return withLockMetaGuard(metaLockPath, options.timeoutMs, async () => {
        await verifyHeldUnlocked();
        return action();
      });
    },
    async release(): Promise<void> {
      if (released) return;
      released = true;
      stopHeartbeat();
      if (renewInFlight) {
        await renewInFlight;
      }
      try {
        await withLockMetaGuard(metaLockPath, Math.min(options.timeoutMs, 5000), async () => {
          const existing = await readPublishLockRecord(lockPath, options.staleLockMs);
          if (existing && existing.ownerId === ownerId) {
            await rm(lockPath, { force: true });
          }
        });
      } catch {
        // 既に他者所有になっているか終了処理中なら安全側で何もしない
      }
    },
  };
}

function isOlderThanCurrent(candidate: DefinitionManifest, existing: DefinitionManifest): boolean {
  if (candidate.mainVersion < existing.mainVersion) return true;
  if (candidate.dailyVersion < existing.dailyVersion) return true;
  if (candidate.bytecodeVersion < existing.bytecodeVersion) return true;
  return false;
}

export interface DirectoryMirrorPublisherOptions {
  keepReleases?: number;
  lockTimeoutMs?: number;
  staleLockMs?: number;
  heartbeatIntervalMs?: number;
  now?: () => number;
  /** 試験用に current 切替直前で停止・遅延を注入するためのフック。 */
  onBeforeSwitchCurrent?: (context: {
    ownerId: string;
    stopHeartbeat: () => void;
  }) => Promise<void> | void;
}

/**
 * 所有者・リース付き排他ロックの下で版ごとの独立ディレクトリ（releases/<releaseId>/）へ
 * 定義一式と manifest.json を書き込み、所有権と世代非巻き戻りを確かめてから
 * 参照先シンボリックリンク（current）を 1 回の rename で切り替える。
 */
export function createDirectoryMirrorPublisher(
  targetDir: string,
  options?: DirectoryMirrorPublisherOptions,
): MirrorPublisher {
  const keepReleases = Math.max(2, options?.keepReleases ?? 2);
  const lockTimeoutMs = options?.lockTimeoutMs ?? 30_000;
  const staleLockMs = options?.staleLockMs ?? 5 * 60 * 1000;
  const heartbeatIntervalMs = options?.heartbeatIntervalMs ?? Math.max(50, Math.floor(staleLockMs / 3));
  const now = options?.now ?? (() => Date.now());

  const readCurrentState = async (
    currentLink: string,
  ): Promise<{ previousRelease: string | null; existingManifest: DefinitionManifest | null }> => {
    try {
      const existingTarget = await readlink(currentLink);
      if (existingTarget.startsWith('releases/')) {
        const previousRelease = existingTarget.slice('releases/'.length);
        const raw = await readFile(join(targetDir, existingTarget, 'manifest.json'), 'utf8');
        return { previousRelease, existingManifest: JSON.parse(raw) as DefinitionManifest };
      }
    } catch {
      // 初回公開時は current が存在しない
    }
    return { previousRelease: null, existingManifest: null };
  };

  return {
    async publish(stagingDir: string, fileNames: string[], manifest: DefinitionManifest): Promise<void> {
      const releasesRoot = join(targetDir, 'releases');
      await mkdir(releasesRoot, { recursive: true });

      const lockPath = join(targetDir, '.publish.lock');
      const lock = await acquirePublishLock(lockPath, {
        timeoutMs: lockTimeoutMs,
        staleLockMs,
        heartbeatIntervalMs,
        now,
      });

      try {
        const currentLink = join(targetDir, 'current');
        const initial = await readCurrentState(currentLink);
        await lock.assertHeld();

        // 同時実行された古い版が新しい現行版を巻き戻さないようにする
        if (initial.existingManifest && isOlderThanCurrent(manifest, initial.existingManifest)) {
          return;
        }

        const tempReleaseDir = join(releasesRoot, `.staging-${manifest.releaseId}`);
        const finalReleaseDir = join(releasesRoot, manifest.releaseId);
        const relativeTarget = join('releases', manifest.releaseId);
        const tempLink = join(targetDir, `.current-${manifest.releaseId}`);

        await mkdir(tempReleaseDir, { recursive: true });
        let promotedFinalDir = false;
        let switchedCurrent = false;
        let previousReleaseForCleanup = initial.previousRelease;
        try {
          for (const name of fileNames) {
            await copyFile(join(stagingDir, name), join(tempReleaseDir, name));
          }
          await writeFile(join(tempReleaseDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

          if (options?.onBeforeSwitchCurrent) {
            await options.onBeforeSwitchCurrent({
              ownerId: lock.ownerId,
              stopHeartbeat: lock.stopHeartbeat,
            });
          }

          await lock.runIfHeld(async () => {
            const latest = await readCurrentState(currentLink);
            previousReleaseForCleanup = latest.previousRelease;
            if (latest.existingManifest && isOlderThanCurrent(manifest, latest.existingManifest)) {
              return;
            }
            await rename(tempReleaseDir, finalReleaseDir);
            promotedFinalDir = true;
            await symlink(relativeTarget, tempLink, 'dir');
            await rename(tempLink, currentLink);
            switchedCurrent = true;
          });
        } catch (err) {
          await Promise.all([
            rm(tempReleaseDir, { recursive: true, force: true }),
            rm(tempLink, { force: true }),
            ...(!switchedCurrent && promotedFinalDir
              ? [rm(finalReleaseDir, { recursive: true, force: true })]
              : []),
          ]);
          throw err;
        }

        if (!switchedCurrent) {
          await rm(tempReleaseDir, { recursive: true, force: true });
          return;
        }

        // ロック所有権を保ったまま現行版と直前版を保護して古い版ディレクトリだけを整理する
        await lock.runIfHeld(async () => {
          const activeTarget = await readlink(currentLink);
          const activeRelease = activeTarget.startsWith('releases/')
            ? activeTarget.slice('releases/'.length)
            : manifest.releaseId;
          const protectedSet = new Set([
            activeRelease,
            ...(previousReleaseForCleanup ? [previousReleaseForCleanup] : []),
          ]);
          const existing = (await readdir(releasesRoot)).filter((name) => !name.startsWith('.')).sort();
          const removable = existing.filter((name) => !protectedSet.has(name));
          const excess = Math.max(0, existing.length - keepReleases);
          for (const stale of removable.slice(0, excess)) {
            await rm(join(releasesRoot, stale), { recursive: true, force: true });
          }
        });
      } finally {
        await lock.release();
      }
    },
  };
}

async function sha256File(filePath: string): Promise<{ sha256: string; bytes: number }> {
  const data = await readFile(filePath);
  const sha256 = createHash('sha256').update(data).digest('hex');
  return { sha256, bytes: data.byteLength };
}

export async function runDefinitionUpdate(options: DefinitionUpdateOptions): Promise<DefinitionUpdateResult> {
  const logger = options.logger ?? createJsonLogger();
  const now = options.now ?? (() => Date.now());
  const startedAt = now();

  try {
    await options.runner.run(options.stagingDir);
  } catch {
    logger.log({
      severity: 'ERROR',
      event: 'definitions_update_failed',
      durationMs: now() - startedAt,
      reason: 'freshclam_failed',
    });
    return { ok: false, reason: 'freshclam_failed' };
  }

  const checker = createFileSystemDefinitionChecker({
    dbDir: options.stagingDir,
    maxAgeSeconds: options.maxAgeSeconds ?? DEFAULT_MAX_DEFINITION_AGE_SECONDS,
  });
  const freshness = await checker.check(now());
  if (!freshness.fresh) {
    logger.log({
      severity: 'ERROR',
      event: 'definitions_update_failed',
      durationMs: now() - startedAt,
      definitionAgeSeconds: freshness.ageSeconds,
      reason: freshness.reason,
    });
    return { ok: false, reason: freshness.reason };
  }

  const entries = await readdir(options.stagingDir);
  const fileNames = entries.filter((name) => DEFINITION_FILE_PATTERN.test(name)).sort();
  if (fileNames.length === 0) {
    return { ok: false, reason: 'definitions_missing' };
  }

  const files: DefinitionManifest['files'] = {};
  for (const name of fileNames) {
    files[name] = await sha256File(join(options.stagingDir, name));
  }

  const releaseId = `m${freshness.mainVersion}-d${freshness.dailyVersion}-b${freshness.bytecodeVersion}-${now()}-${randomBytes(4).toString('hex')}`;
  const manifest: DefinitionManifest = {
    releaseId,
    bundleId: freshness.bundleId,
    mainVersion: freshness.mainVersion,
    dailyVersion: freshness.dailyVersion,
    bytecodeVersion: freshness.bytecodeVersion,
    dailyIssuedAt: new Date(freshness.issuedAtMs).toISOString(),
    publishedAt: new Date(now()).toISOString(),
    files,
  };

  try {
    await options.publisher.publish(options.stagingDir, fileNames, manifest);
  } catch (err) {
    const reason =
      err instanceof Error && (err.message === 'publish_lock_lost' || err.message === 'publish_lock_timeout')
        ? err.message
        : 'mirror_publish_failed';
    logger.log({
      severity: 'ERROR',
      event: 'definitions_update_failed',
      durationMs: now() - startedAt,
      definitionAgeSeconds: freshness.ageSeconds,
      reason,
    });
    return { ok: false, reason };
  }

  logger.log({
    severity: 'INFO',
    event: 'definitions_updated',
    durationMs: now() - startedAt,
    definitionAgeSeconds: freshness.ageSeconds,
  });
  return { ok: true, manifest, ageSeconds: freshness.ageSeconds };
}
