import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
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
  dailyVersion: number;
  mainVersion: number;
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

/**
 * 版ごとの独立ディレクトリ（releases/<releaseId>/）へ定義一式と manifest.json を
 * すべて書き終えてから、参照先シンボリックリンク（current）を 1 回の rename で切り替える。
 * 途中の状態で新旧の定義や manifest が混ざらない。
 */
export function createDirectoryMirrorPublisher(
  targetDir: string,
  options?: { keepReleases?: number },
): MirrorPublisher {
  const keepReleases = Math.max(2, options?.keepReleases ?? 2);
  return {
    async publish(stagingDir: string, fileNames: string[], manifest: DefinitionManifest): Promise<void> {
      const releasesRoot = join(targetDir, 'releases');
      await mkdir(releasesRoot, { recursive: true });

      const tempReleaseDir = join(releasesRoot, `.staging-${manifest.releaseId}`);
      const finalReleaseDir = join(releasesRoot, manifest.releaseId);
      const relativeTarget = join('releases', manifest.releaseId);
      const tempLink = join(targetDir, `.current-${manifest.releaseId}`);
      const currentLink = join(targetDir, 'current');

      let previousRelease: string | null = null;
      try {
        const existingTarget = await readlink(currentLink);
        if (existingTarget.startsWith('releases/')) {
          previousRelease = existingTarget.slice('releases/'.length);
        }
      } catch {
        // 初回公開時は current が存在しない
      }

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

      // 現行版と直前版を残し、古い版ディレクトリだけを整理する
      const existing = (await readdir(releasesRoot)).filter((name) => !name.startsWith('.')).sort();
      const protectedSet = new Set([manifest.releaseId, ...(previousRelease ? [previousRelease] : [])]);
      const removable = existing.filter((name) => !protectedSet.has(name));
      const excess = Math.max(0, existing.length - keepReleases);
      for (const stale of removable.slice(0, excess)) {
        await rm(join(releasesRoot, stale), { recursive: true, force: true });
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

  const releaseId = `m${freshness.mainVersion}-d${freshness.dailyVersion}-${now()}-${randomBytes(4).toString('hex')}`;
  const manifest: DefinitionManifest = {
    releaseId,
    dailyVersion: freshness.dailyVersion,
    mainVersion: freshness.mainVersion,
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
