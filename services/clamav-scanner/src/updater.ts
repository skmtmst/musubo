import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  createFileSystemDefinitionChecker,
  DEFAULT_MAX_DEFINITION_AGE_SECONDS,
} from './definitions.js';
import { createJsonLogger, type SafeLogger } from './logger.js';

const execFileAsync = promisify(execFile);

export interface DefinitionManifest {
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
      const args = ['--datadir', stagingDir, '--no-dns', '--stdout'];
      if (options?.configPath) args.push('--config-file', options.configPath);
      await execFileAsync(binary, args, { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
    },
  };
}

/**
 * ローカルディレクトリ向け原子的ミラー公開器。
 * 一時ファイルへ書き込んでから rename で差し替え、壊れた途中の状態を露出しない。
 */
export function createDirectoryMirrorPublisher(targetDir: string): MirrorPublisher {
  return {
    async publish(stagingDir: string, fileNames: string[], manifest: DefinitionManifest): Promise<void> {
      await mkdir(targetDir, { recursive: true });
      const suffix = `.tmp-${process.pid}-${Date.now()}`;
      const stagedPaths: Array<{ tmp: string; final: string }> = [];
      try {
        for (const name of fileNames) {
          const tmp = join(targetDir, `${name}${suffix}`);
          await copyFile(join(stagingDir, name), tmp);
          stagedPaths.push({ tmp, final: join(targetDir, name) });
        }
        const manifestTmp = join(targetDir, `manifest.json${suffix}`);
        await writeFile(manifestTmp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
        stagedPaths.push({ tmp: manifestTmp, final: join(targetDir, 'manifest.json') });
        for (const item of stagedPaths) {
          await rename(item.tmp, item.final);
        }
      } catch (err) {
        await Promise.all(stagedPaths.map((item) => rm(item.tmp, { force: true })));
        throw err;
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

  const manifest: DefinitionManifest = {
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
