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
  rmdir,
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
const CUSTOM_DEFINITION_FILE_PATTERN = /^custom-[a-z0-9][a-z0-9._-]{0,47}\.(?:ndb|hdb)$/;

function isPublishableDefinitionFile(name: string): boolean {
  return DEFINITION_FILE_PATTERN.test(name) || CUSTOM_DEFINITION_FILE_PATTERN.test(name);
}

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
  fencedLinkPath: string;
  assertHeld(): Promise<void>;
  stopHeartbeat(): void;
  release(): Promise<void>;
}

const LOCK_RECORD_BYTES = 256;
const OWNER_FILE_PREFIX = 'owner-';
const OWNER_FILE_SUFFIX = '.json';
const FENCED_LINK_PREFIX = 'next-current-';

function encodeFixedLockRecord(record: PublishLockRecord): Buffer {
  const json = JSON.stringify(record);
  if (Buffer.byteLength(json, 'utf8') >= LOCK_RECORD_BYTES) {
    throw new Error('publish_lock_record_too_large');
  }
  const buf = Buffer.alloc(LOCK_RECORD_BYTES, 0x20);
  buf.write(json, 0, 'utf8');
  buf[LOCK_RECORD_BYTES - 1] = 0x0a;
  return buf;
}

function parseLockRecordText(raw: string): PublishLockRecord | null {
  try {
    const parsed = JSON.parse(raw.trim()) as Partial<PublishLockRecord>;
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
  } catch {
    // 読取中や破損時は呼び出し側で安全に扱う
  }
  return null;
}

async function readOwnerFile(
  filePath: string,
  fallbackStaleMs: number,
): Promise<{ record: PublishLockRecord | null; mtimeMs: number } | null> {
  try {
    const [raw, info] = await Promise.all([readFile(filePath, 'utf8'), stat(filePath)]);
    return { record: parseLockRecordText(raw), mtimeMs: info.mtimeMs };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    try {
      const info = await stat(filePath);
      return { record: null, mtimeMs: info.mtimeMs + fallbackStaleMs };
    } catch {
      return null;
    }
  }
}

/**
 * 補助ロックの時間削除に一切頼らず、POSIX の原子的ディレクトリ rename・
 * 所有者固有ファイル（owner-<ownerId>.json）・ロック内フェンスリンク（next-current-<ownerId>）・
 * inode 照合・空ディレクトリ限定削除（rmdir）で排他ロックと公開フェンスを実現する。
 *
 * - ロック取得時にステージディレクトリへ owner-<ownerId>.json と next-current-<ownerId>（current 候補リンク）
 *   の両方を入れてから .publish.lock.d へ原子的に rename する。
 * - 失効回収時は失効済みの特定 ownerId に属する owner-* と next-current-* だけを名前指定で削除し、
 *   空ディレクトリのみ rmdir する（他者の有効ロックは ENOTEMPTY でカーネル保護）。
 * - 公開時の current 切替はロック内の next-current-<ownerId> を直接 rename するため、
 *   所有権確認直後に長時間停止して失効・回収された場合、復帰後の rename 自体がカーネルから ENOENT で拒否され
 *   current を絶対に上書きできない。
 */
async function acquirePublishLock(
  lockDir: string,
  options: {
    timeoutMs: number;
    staleLockMs: number;
    heartbeatIntervalMs: number;
    now: () => number;
    fencedLinkTarget: string;
  },
): Promise<PublishLockHandle> {
  const ownerId = `${process.pid}-${randomBytes(12).toString('hex')}`;
  const ownerFileName = `${OWNER_FILE_PREFIX}${ownerId}${OWNER_FILE_SUFFIX}`;
  const fencedLinkName = `${FENCED_LINK_PREFIX}${ownerId}`;
  const ownerFilePath = join(lockDir, ownerFileName);
  const fencedLinkPath = join(lockDir, fencedLinkName);
  const stageDir = `${lockDir}.stage-${ownerId}`;
  const stageOwnerPath = join(stageDir, ownerFileName);
  const stageFencedLinkPath = join(stageDir, fencedLinkName);
  const deadline = Date.now() + options.timeoutMs;
  let dirIno = -1;

  // 所有者ファイルと current 公開用フェンスリンクを先に入れたステージディレクトリを作り、
  // 非空のまま rename することで空ロックの隙間と公開 TOCTOU の両方を防ぐ
  await mkdir(stageDir, { recursive: true });
  try {
    await symlink(options.fencedLinkTarget, stageFencedLinkPath, 'dir');

    while (true) {
      const currentTime = options.now();
      const initialBuf = encodeFixedLockRecord({
        ownerId,
        pid: process.pid,
        acquiredAtMs: currentTime,
        leaseUntilMs: currentTime + options.staleLockMs,
      });
      await writeFile(stageOwnerPath, initialBuf);
      const stageStat = await stat(stageDir);

      try {
        await rename(stageDir, lockDir);
        dirIno = stageStat.ino;
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EACCES') {
          throw err;
        }
      }

      // 既存ロックディレクトリの所有者ファイルを確認し、完全に失効済みの所有者ファイルとフェンスリンクだけ回収する
      try {
        const entries = await readdir(lockDir);
        const ownerFiles = entries.filter(
          (name) => name.startsWith(OWNER_FILE_PREFIX) && name.endsWith(OWNER_FILE_SUFFIX),
        );
        const inspectTime = options.now();

        if (ownerFiles.length === 0) {
          // 既に誰かが失効ファイルを消した直後の空ディレクトリのみ rmdir を試行する（非空なら ENOTEMPTY で保護）
          await rmdir(lockDir).catch(() => {});
          continue;
        }

        let allExpired = true;
        const expiredOwnerIds: string[] = [];
        for (const name of ownerFiles) {
          const full = join(lockDir, name);
          const info = await readOwnerFile(full, options.staleLockMs);
          if (!info) continue;
          const leaseUntil = info.record ? info.record.leaseUntilMs : info.mtimeMs + options.staleLockMs;
          if (inspectTime <= leaseUntil) {
            allExpired = false;
            break;
          }
          const staleId = name.slice(OWNER_FILE_PREFIX.length, -OWNER_FILE_SUFFIX.length);
          if (staleId.length > 0) {
            expiredOwnerIds.push(staleId);
          }
        }

        if (allExpired && expiredOwnerIds.length > 0) {
          for (const staleId of expiredOwnerIds) {
            const staleOwnerPath = join(lockDir, `${OWNER_FILE_PREFIX}${staleId}${OWNER_FILE_SUFFIX}`);
            const staleFencedLinkPath = join(lockDir, `${FENCED_LINK_PREFIX}${staleId}`);
            const recheck = await readOwnerFile(staleOwnerPath, options.staleLockMs);
            if (!recheck) continue;
            const recheckLease = recheck.record
              ? recheck.record.leaseUntilMs
              : recheck.mtimeMs + options.staleLockMs;
            if (options.now() > recheckLease) {
              // 失効した旧所有者のフェンスリンクを先に無効化してから所有者ファイルを削除する
              await rm(staleFencedLinkPath, { force: true }).catch(() => {});
              await rm(staleOwnerPath, { force: true }).catch(() => {});
            }
          }
          // 空になった場合だけカーネルが rmdir を通す（他者の新ファイルがあれば ENOTEMPTY で保護）
          await rmdir(lockDir).catch(() => {});
          continue;
        }
      } catch (inspectErr) {
        if ((inspectErr as NodeJS.ErrnoException)?.code === 'ENOENT') {
          continue;
        }
      }

      if (Date.now() >= deadline) {
        throw new Error('publish_lock_timeout');
      }
      await new Promise((resolve) => setTimeout(resolve, 15 + Math.floor(Math.random() * 20)));
    }
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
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
      const dirStat = await stat(lockDir);
      if (dirStat.ino !== dirIno) {
        stopHeartbeat();
        return;
      }
      // O_CREAT を付けない r+ で開くため、他者のディレクトリへすり替わっていれば必ず ENOENT になる
      const handle = await open(ownerFilePath, 'r+');
      try {
        const readBuf = Buffer.alloc(LOCK_RECORD_BYTES);
        const { bytesRead } = await handle.read(readBuf, 0, LOCK_RECORD_BYTES, 0);
        const existing = parseLockRecordText(readBuf.subarray(0, bytesRead).toString('utf8'));
        const currentTime = options.now();
        if (!existing || existing.ownerId !== ownerId || currentTime > existing.leaseUntilMs) {
          stopHeartbeat();
          return;
        }
        const dirRecheck = await stat(lockDir);
        if (dirRecheck.ino !== dirIno) {
          stopHeartbeat();
          return;
        }
        const nextBuf = encodeFixedLockRecord({
          ...existing,
          leaseUntilMs: currentTime + options.staleLockMs,
        });
        await handle.write(nextBuf, 0, LOCK_RECORD_BYTES, 0);
      } finally {
        await handle.close();
      }
    } catch {
      stopHeartbeat();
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

  const assertHeld = async (): Promise<void> => {
    try {
      const dirStat = await stat(lockDir);
      if (dirStat.ino !== dirIno) {
        stopHeartbeat();
        throw new Error('publish_lock_lost');
      }
      const info = await readOwnerFile(ownerFilePath, options.staleLockMs);
      const currentTime = options.now();
      if (!info?.record || info.record.ownerId !== ownerId || currentTime > info.record.leaseUntilMs) {
        stopHeartbeat();
        throw new Error('publish_lock_lost');
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'publish_lock_lost') throw err;
      stopHeartbeat();
      throw new Error('publish_lock_lost');
    }
  };

  return {
    ownerId,
    fencedLinkPath,
    stopHeartbeat,
    assertHeld,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      stopHeartbeat();
      if (renewInFlight) {
        await renewInFlight;
      }
      try {
        const dirStat = await stat(lockDir);
        if (dirStat.ino !== dirIno) {
          return;
        }
        // 自分の ownerId に属するファイルだけを削除し、空のときだけ rmdir する（他者ロックは ENOTEMPTY で保護）
        await rm(fencedLinkPath, { force: true });
        await rm(ownerFilePath, { force: true });
        await rmdir(lockDir);
      } catch {
        // 既に他者所有（ENOENT / ENOTEMPTY）なら一切触れず安全に終了する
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
  /** 試験用に所有権確認前の停止・遅延を注入するためのフック。 */
  onBeforeSwitchCurrent?: (context: {
    ownerId: string;
    stopHeartbeat: () => void;
  }) => Promise<void> | void;
  /** 試験用に最終 assertHeld 直後・current 切替 rename 直前での停止を注入するためのフック。 */
  onBeforeFinalCurrentRename?: (context: {
    ownerId: string;
    stopHeartbeat: () => void;
  }) => Promise<void> | void;
}

/**
 * 所有者・リース付き排他ディレクトリロックの下で版ごとの独立ディレクトリ（releases/<releaseId>/）へ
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

      const relativeTarget = join('releases', manifest.releaseId);
      const lockDir = join(targetDir, '.publish.lock.d');
      const lock = await acquirePublishLock(lockDir, {
        timeoutMs: lockTimeoutMs,
        staleLockMs,
        heartbeatIntervalMs,
        now,
        fencedLinkTarget: relativeTarget,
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

          await lock.assertHeld();
          const latest = await readCurrentState(currentLink);
          previousReleaseForCleanup = latest.previousRelease;
          if (latest.existingManifest && isOlderThanCurrent(manifest, latest.existingManifest)) {
            await rm(tempReleaseDir, { recursive: true, force: true });
            return;
          }
          await lock.assertHeld();
          await rename(tempReleaseDir, finalReleaseDir);
          promotedFinalDir = true;
          await lock.assertHeld();

          if (options?.onBeforeFinalCurrentRename) {
            await options.onBeforeFinalCurrentRename({
              ownerId: lock.ownerId,
              stopHeartbeat: lock.stopHeartbeat,
            });
          }

          // ロック内フェンスリンク（.publish.lock.d/next-current-<ownerId>）を直接 current へ rename する。
          // 失効回収でロック内リンクが無効化されていれば、この rename 自体が ENOENT で失敗し current を上書きできない。
          try {
            await rename(lock.fencedLinkPath, currentLink);
          } catch (renameErr) {
            if ((renameErr as NodeJS.ErrnoException)?.code === 'ENOENT') {
              throw new Error('publish_lock_lost');
            }
            throw renameErr;
          }
          switchedCurrent = true;
        } catch (err) {
          await Promise.all([
            rm(tempReleaseDir, { recursive: true, force: true }),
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
        await lock.assertHeld();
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
          await lock.assertHeld();
          await rm(join(releasesRoot, stale), { recursive: true, force: true });
        }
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
  const fileNames = entries.filter((name) => isPublishableDefinitionFile(name)).sort();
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
