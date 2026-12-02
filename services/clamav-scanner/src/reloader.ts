import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ClamdClient } from './clamd-client.js';
import {
  buildCanaryNdbLine,
  createFileSystemDefinitionChecker,
  DEFAULT_MAX_DEFINITION_AGE_SECONDS,
} from './definitions.js';
import { createJsonLogger, type SafeLogger } from './logger.js';

export const CANARY_FILE_NAME = 'release-canary.ndb';
const DEFINITION_FILE_PATTERN = /^(?:main|daily|bytecode)\.(?:cvd|cld)$/;

interface ManifestWithChecksums {
  files?: Record<string, { sha256?: unknown; bytes?: unknown }>;
}

export type SyncMirrorResult =
  | { ok: true; changed: boolean; bundleId: string; dailyVersion: number }
  | { ok: false; reason: string };

async function resolveMirrorDir(mirrorSourceDir: string): Promise<string | null> {
  const currentPath = join(mirrorSourceDir, 'current');
  try {
    const resolved = await realpath(currentPath);
    if ((await stat(resolved)).isDirectory()) return resolved;
  } catch {
    // current リンクが無い場合は直下を使う
  }
  try {
    const resolved = await realpath(mirrorSourceDir);
    if ((await stat(resolved)).isDirectory()) return resolved;
  } catch {
    return null;
  }
  return null;
}

async function verifyManifestChecksums(dir: string): Promise<boolean> {
  let manifestText: string;
  try {
    manifestText = await readFile(join(dir, 'manifest.json'), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return true;
    return false;
  }
  let manifest: ManifestWithChecksums;
  try {
    manifest = JSON.parse(manifestText) as ManifestWithChecksums;
  } catch {
    return false;
  }
  if (!manifest.files || typeof manifest.files !== 'object') return true;
  for (const [name, meta] of Object.entries(manifest.files)) {
    if (!DEFINITION_FILE_PATTERN.test(name)) continue;
    if (typeof meta?.sha256 !== 'string' || typeof meta?.bytes !== 'number') return false;
    try {
      const data = await readFile(join(dir, name));
      if (data.byteLength !== meta.bytes) return false;
      const digest = createHash('sha256').update(data).digest('hex');
      if (digest !== meta.sha256) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function writeCanaryForBundle(dbDir: string, bundleId: string): Promise<void> {
  const expected = buildCanaryNdbLine(bundleId);
  const canaryPath = join(dbDir, CANARY_FILE_NAME);
  const tmpPath = join(dbDir, `.${CANARY_FILE_NAME}.tmp-${process.pid}-${Date.now()}`);
  await writeFile(tmpPath, expected, 'utf8');
  await rename(tmpPath, canaryPath);
}

/**
 * 既存の dbDir に定義一式がそろっている場合、対応する canary ファイルを準備する。
 */
export async function ensureCanaryInDbDir(options: {
  dbDir: string;
  maxAgeSeconds?: number;
  nowMs?: number;
}): Promise<{ ok: true; bundleId: string } | { ok: false; reason: string }> {
  const checker = createFileSystemDefinitionChecker({
    dbDir: options.dbDir,
    maxAgeSeconds: options.maxAgeSeconds ?? DEFAULT_MAX_DEFINITION_AGE_SECONDS,
  });
  const checked = await checker.check(options.nowMs ?? Date.now());
  if (!checked.fresh) {
    return { ok: false, reason: checked.reason };
  }
  await writeCanaryForBundle(options.dbDir, checked.bundleId);
  return { ok: true, bundleId: checked.bundleId };
}

/**
 * ミラー元（current が指す不変の版ディレクトリ）を検証してから dbDir へ一式を同期し、
 * main / daily / bytecode の 3 点すべてに紐づく canary 署名を書き込む。
 */
export async function syncMirrorToDbDir(options: {
  mirrorSourceDir: string;
  dbDir: string;
  maxAgeSeconds?: number;
  nowMs?: number;
}): Promise<SyncMirrorResult> {
  const nowMs = options.nowMs ?? Date.now();
  const maxAgeSeconds = options.maxAgeSeconds ?? DEFAULT_MAX_DEFINITION_AGE_SECONDS;
  const resolvedSource = await resolveMirrorDir(options.mirrorSourceDir);
  if (!resolvedSource) {
    return { ok: false, reason: 'mirror_source_missing' };
  }

  const sourceChecker = createFileSystemDefinitionChecker({ dbDir: resolvedSource, maxAgeSeconds });
  const candidate = await sourceChecker.check(nowMs);
  if (!candidate.fresh) {
    return { ok: false, reason: candidate.reason };
  }
  if (!(await verifyManifestChecksums(resolvedSource))) {
    return { ok: false, reason: 'mirror_checksum_mismatch' };
  }

  await mkdir(options.dbDir, { recursive: true });
  const targetChecker = createFileSystemDefinitionChecker({ dbDir: options.dbDir, maxAgeSeconds });
  const current = await targetChecker.check(nowMs);
  if (current.fresh && current.bundleId === candidate.bundleId) {
    // canary ファイルが一致していれば変更なし
    try {
      const existingCanary = await readFile(join(options.dbDir, CANARY_FILE_NAME), 'utf8');
      if (existingCanary === buildCanaryNdbLine(candidate.bundleId)) {
        return { ok: true, changed: false, bundleId: candidate.bundleId, dailyVersion: candidate.dailyVersion };
      }
    } catch {
      // canary が無ければ作り直す
    }
    await writeCanaryForBundle(options.dbDir, candidate.bundleId);
    return { ok: true, changed: true, bundleId: candidate.bundleId, dailyVersion: candidate.dailyVersion };
  }

  const entries = await readdir(resolvedSource);
  const defFiles = entries.filter((name) => DEFINITION_FILE_PATTERN.test(name)).sort();
  const suffix = `.tmp-${process.pid}-${nowMs}`;
  const staged: Array<{ tmp: string; final: string }> = [];
  try {
    for (const name of defFiles) {
      const tmp = join(options.dbDir, `${name}${suffix}`);
      await copyFile(join(resolvedSource, name), tmp);
      staged.push({ tmp, final: join(options.dbDir, name) });
    }
    if (entries.includes('manifest.json')) {
      const tmpManifest = join(options.dbDir, `manifest.json${suffix}`);
      await copyFile(join(resolvedSource, 'manifest.json'), tmpManifest);
      staged.push({ tmp: tmpManifest, final: join(options.dbDir, 'manifest.json') });
    }
    const tmpCanary = join(options.dbDir, `.${CANARY_FILE_NAME}${suffix}`);
    await writeFile(tmpCanary, buildCanaryNdbLine(candidate.bundleId), 'utf8');
    staged.push({ tmp: tmpCanary, final: join(options.dbDir, CANARY_FILE_NAME) });

    // 旧拡張子（.cvd と .cld の混在）を残さないよう差し替え前に整理する
    const existingTargetFiles = await readdir(options.dbDir);
    const nextNames = new Set(defFiles);
    for (const oldName of existingTargetFiles) {
      if (DEFINITION_FILE_PATTERN.test(oldName) && !nextNames.has(oldName)) {
        await rm(join(options.dbDir, oldName), { force: true });
      }
    }

    for (const item of staged) {
      await rename(item.tmp, item.final);
    }
  } catch (err) {
    await Promise.all(staged.map((item) => rm(item.tmp, { force: true })));
    throw err;
  }

  return { ok: true, changed: true, bundleId: candidate.bundleId, dailyVersion: candidate.dailyVersion };
}

export interface DefinitionReloaderOptions {
  mirrorSourceDir: string;
  dbDir: string;
  clamd: ClamdClient;
  maxAgeSeconds?: number;
  reloadTimeoutMs?: number;
  pollIntervalMs?: number;
  logger?: SafeLogger;
  now?: () => number;
}

export type ReloadCycleResult =
  | { ok: true; reloaded: boolean; bundleId: string }
  | { ok: false; reason: string };

/**
 * 稼働中にミラーから新しい定義一式を同期し、clamd へ RELOAD を送ったうえで
 * VERSION と canary 署名の両方が新 bundleId に切り替わったことを確かめる。
 */
export function createDefinitionReloader(options: DefinitionReloaderOptions) {
  const logger = options.logger ?? createJsonLogger();
  const now = options.now ?? (() => Date.now());
  const reloadTimeoutMs = options.reloadTimeoutMs ?? 60_000;
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  let inFlight: Promise<ReloadCycleResult> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const runOnceInternal = async (): Promise<ReloadCycleResult> => {
    const startedAt = now();
    let sync: SyncMirrorResult;
    try {
      sync = await syncMirrorToDbDir({
        mirrorSourceDir: options.mirrorSourceDir,
        dbDir: options.dbDir,
        maxAgeSeconds: options.maxAgeSeconds,
        nowMs: now(),
      });
    } catch {
      logger.log({
        severity: 'ERROR',
        event: 'definitions_reload_failed',
        durationMs: now() - startedAt,
        reason: 'mirror_sync_error',
      });
      return { ok: false, reason: 'mirror_sync_error' };
    }

    if (!sync.ok) {
      logger.log({
        severity: 'ERROR',
        event: 'definitions_reload_failed',
        durationMs: now() - startedAt,
        reason: sync.reason,
      });
      return { ok: false, reason: sync.reason };
    }

    // すでに clamd がこの bundleId を読み込み済みなら再読込不要
    if (!sync.changed) {
      const [ver, canaryOk] = await Promise.all([
        options.clamd.version(2000),
        options.clamd.probeCanary(sync.bundleId, 2000),
      ]);
      if (ver.ok && ver.dailyVersion === sync.dailyVersion && canaryOk) {
        return { ok: true, reloaded: false, bundleId: sync.bundleId };
      }
    }

    const reloadAccepted = await options.clamd.reload(5000);
    if (!reloadAccepted) {
      logger.log({
        severity: 'ERROR',
        event: 'definitions_reload_failed',
        durationMs: now() - startedAt,
        reason: 'clamd_reload_rejected',
      });
      return { ok: false, reason: 'clamd_reload_rejected' };
    }

    const deadline = Date.now() + reloadTimeoutMs;
    while (Date.now() <= deadline) {
      const [ver, canaryOk] = await Promise.all([
        options.clamd.version(2000),
        options.clamd.probeCanary(sync.bundleId, 2000),
      ]);
      if (ver.ok && ver.dailyVersion === sync.dailyVersion && canaryOk) {
        logger.log({
          severity: 'INFO',
          event: 'definitions_reloaded',
          durationMs: now() - startedAt,
        });
        return { ok: true, reloaded: true, bundleId: sync.bundleId };
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    logger.log({
      severity: 'ERROR',
      event: 'definitions_reload_failed',
      durationMs: now() - startedAt,
      reason: 'clamd_reload_timeout',
    });
    return { ok: false, reason: 'clamd_reload_timeout' };
  };

  const syncNow = (): Promise<ReloadCycleResult> => {
    if (!inFlight) {
      inFlight = runOnceInternal().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };

  return {
    syncNow,
    start(intervalMs: number): void {
      if (timer) return;
      timer = setInterval(() => {
        void syncNow();
      }, Math.max(1000, intervalMs));
      timer.unref();
    },
    stop(): void {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
