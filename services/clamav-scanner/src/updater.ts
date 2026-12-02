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

async function acquirePublishLock(
  lockPath: string,
  options: { timeoutMs: number; staleLockMs: number },
): Promise<() => Promise<void>> {
  const deadline = Date.now() + options.timeoutMs;
  while (true) {
    try {
      const handle = await open(lockPath, 'wx');
      try {
        await handle.writeFile(`${process.pid}:${Date.now()}\n`, 'utf8');
      } finally {
        await handle.close();
      }
      return async () => {
        await rm(lockPath, { force: true });
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > options.staleLockMs) {
          await rm(lockPath, { force: true });
          continue;
        }
      } catch {
        // 競合相手が解放した直後ならそのまま再試行する
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error('publish_lock_timeout');
      }
      await new Promise((resolve) => setTimeout(resolve, 15 + Math.floor(Math.random() * 20)));
    }
  }
}

function isOlderThanCurrent(candidate: DefinitionManifest, existing: DefinitionManifest): boolean {
  if (candidate.mainVersion < existing.mainVersion) return true;
  if (candidate.dailyVersion < existing.dailyVersion) return true;
  if (candidate.bytecodeVersion < existing.bytecodeVersion) return true;
  return false;
}

/**
 * 排他ロック（O_CREAT|O_EXCL）の下で版ごとの独立ディレクトリ（releases/<releaseId>/）へ
 * 定義一式と manifest.json を書き込み、世代が巻き戻らないことを確かめてから
 * 参照先シンボリックリンク（current）を 1 回の rename で切り替える。
 */
export function createDirectoryMirrorPublisher(
  targetDir: string,
  options?: { keepReleases?: number; lockTimeoutMs?: number; staleLockMs?: number },
): MirrorPublisher {
  const keepReleases = Math.max(2, options?.keepReleases ?? 2);
  const lockTimeoutMs = options?.lockTimeoutMs ?? 30_000;
  const staleLockMs = options?.staleLockMs ?? 5 * 60 * 1000;

  return {
    async publish(stagingDir: string, fileNames: string[], manifest: DefinitionManifest): Promise<void> {
      const releasesRoot = join(targetDir, 'releases');
      await mkdir(releasesRoot, { recursive: true });

      const lockPath = join(targetDir, '.publish.lock');
      const releaseLock = await acquirePublishLock(lockPath, {
        timeoutMs: lockTimeoutMs,
        staleLockMs,
      });

      try {
        const currentLink = join(targetDir, 'current');
        let previousRelease: string | null = null;
        let existingManifest: DefinitionManifest | null = null;
        try {
          const existingTarget = await readlink(currentLink);
          if (existingTarget.startsWith('releases/')) {
            previousRelease = existingTarget.slice('releases/'.length);
            const raw = await readFile(join(targetDir, existingTarget, 'manifest.json'), 'utf8');
            existingManifest = JSON.parse(raw) as DefinitionManifest;
          }
        } catch {
          // 初回公開時は current が存在しない
        }

        // 同時実行された古い版が新しい現行版を巻き戻さないようにする
        if (existingManifest && isOlderThanCurrent(manifest, existingManifest)) {
          return;
        }

        const tempReleaseDir = join(releasesRoot, `.staging-${manifest.releaseId}`);
        const finalReleaseDir = join(releasesRoot, manifest.releaseId);
        const relativeTarget = join('releases', manifest.releaseId);
        const tempLink = join(targetDir, `.current-${manifest.releaseId}`);

        await mkdir(tempReleaseDir, { recursive: true });
        try {
          for (const name of fileNames) {
            await copyFile(join(stagingDir, name), join(tempReleaseDir, name));
          }
          await writeFile(join(tempReleaseDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
          await rename(tempReleaseDir, finalReleaseDir);

          await symlink(relativeTarget, tempLink, 'dir');
          await rename(tempLink, currentLink);
        } catch (err) {
          await Promise.all([
            rm(tempReleaseDir, { recursive: true, force: true }),
            rm(tempLink, { force: true }),
          ]);
          throw err;
        }

        // ロック内で現行版と直前版を保護したうえで古い版ディレクトリだけを整理する
        const activeTarget = await readlink(currentLink);
        const activeRelease = activeTarget.startsWith('releases/')
          ? activeTarget.slice('releases/'.length)
          : manifest.releaseId;
        const protectedSet = new Set([activeRelease, ...(previousRelease ? [previousRelease] : [])]);
        const existing = (await readdir(releasesRoot)).filter((name) => !name.startsWith('.')).sort();
        const removable = existing.filter((name) => !protectedSet.has(name));
        const excess = Math.max(0, existing.length - keepReleases);
        for (const stale of removable.slice(0, excess)) {
          await rm(join(releasesRoot, stale), { recursive: true, force: true });
        }
      } finally {
        await releaseLock();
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
  } catch {
    logger.log({
      severity: 'ERROR',
      event: 'definitions_update_failed',
      durationMs: now() - startedAt,
      definitionAgeSeconds: freshness.ageSeconds,
      reason: 'mirror_publish_failed',
    });
    return { ok: false, reason: 'mirror_publish_failed' };
  }

  logger.log({
    severity: 'INFO',
    event: 'definitions_updated',
    durationMs: now() - startedAt,
    definitionAgeSeconds: freshness.ageSeconds,
  });
  return { ok: true, manifest, ageSeconds: freshness.ageSeconds };
}
