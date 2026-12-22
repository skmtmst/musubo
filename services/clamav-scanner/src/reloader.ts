import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ClamdClient } from './clamd-client.js';
import {
  buildCanaryNdbLine,
  createFileSystemDefinitionChecker,
  CUSTOM_DEFINITION_FILE_PATTERN,
  DEFAULT_MAX_DEFINITION_AGE_SECONDS,
} from './definitions.js';
import { createJsonLogger, type SafeLogger } from './logger.js';

export const CANARY_FILE_NAME = 'release-canary.ndb';
const DEFINITION_FILE_PATTERN = /^(?:main|daily|bytecode)\.(?:cvd|cld)$/;

function isSyncableDefinitionFile(name: string): boolean {
  return DEFINITION_FILE_PATTERN.test(name) || CUSTOM_DEFINITION_FILE_PATTERN.test(name);
}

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
    if (!isSyncableDefinitionFile(name)) continue;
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
  const defFiles = entries.filter((name) => isSyncableDefinitionFile(name)).sort();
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

    // 旧拡張子（.cvd と .cld の混在）や新版から外れた旧カスタム定義を残さないよう整理する
    const existingTargetFiles = await readdir(options.dbDir);
    const nextNames = new Set(defFiles);
    for (const oldName of existingTargetFiles) {
      if (isSyncableDefinitionFile(oldName) && !nextNames.has(oldName)) {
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

export type DefinitionSyncState =
  | { ok: true; generation: number; bundleId?: string }
  | { ok: false; generation: number; reason: string };

export interface DefinitionSyncStatusProvider {
  getSyncState(): DefinitionSyncState;
  awaitSettled?(timeoutMs?: number): Promise<DefinitionSyncState>;
}

export interface DefinitionReloaderOptions {
  mirrorSourceDir: string;
  dbDir: string;
  clamd: ClamdClient;
  ensureClamdRunning?: () => Promise<boolean>;
  maxAgeSeconds?: number;
  reloadTimeoutMs?: number;
  pollIntervalMs?: number;
  logger?: SafeLogger;
  now?: () => number;
  /** 試験用に同期開始直後・ミラー取得前のタイミングを観測・制御するためのフック。 */
  onBeforeSyncMirror?: () => Promise<void> | void;
}

export type ReloadCycleResult =
  | { ok: true; reloaded: boolean; bundleId: string }
  | { ok: false; reason: string };

/**
 * 稼働中にミラーから新しい定義一式を同期し、未起動の clamd があれば起動したうえで
 * RELOAD 後の VERSION と canary 署名の両方が新 bundleId に切り替わったことを確かめる。
 * 初回同期完了前・同期開始直後・切替中・同期失敗中は常に非 2xx（fail-closed）となる状態と
 * 単調増加する同期世代（generation）を保持する。
 */
export function createDefinitionReloader(options: DefinitionReloaderOptions) {
  const logger = options.logger ?? createJsonLogger();
  const now = options.now ?? (() => Date.now());
  const reloadTimeoutMs = options.reloadTimeoutMs ?? 60_000;
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  let inFlight: Promise<ReloadCycleResult> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let syncGeneration = 0;
  let hasCompletedInitialSync = false;
  // 初回確認が終わるまでは未同期（503）として扱い、旧定義で clean を返さない
  let syncState: DefinitionSyncState = {
    ok: false,
    generation: 0,
    reason: 'definitions_sync_pending',
  };

  const failCycle = (reason: string, startedAt: number, generation: number): ReloadCycleResult => {
    syncState = { ok: false, generation, reason };
    logger.log({
      severity: 'ERROR',
      event: 'definitions_reload_failed',
      durationMs: now() - startedAt,
      reason,
    });
    return { ok: false, reason };
  };

  const runOnceInternal = async (generation: number): Promise<ReloadCycleResult> => {
    const startedAt = now();
    let sync: SyncMirrorResult;
    try {
      if (options.onBeforeSyncMirror) {
        await options.onBeforeSyncMirror();
      }
      sync = await syncMirrorToDbDir({
        mirrorSourceDir: options.mirrorSourceDir,
        dbDir: options.dbDir,
        maxAgeSeconds: options.maxAgeSeconds,
        nowMs: now(),
      });
    } catch {
      return failCycle('mirror_sync_error', startedAt, generation);
    }

    if (!sync.ok) {
      return failCycle(sync.reason, startedAt, generation);
    }

    if (sync.changed) {
      syncState = { ok: false, generation, reason: 'definitions_reloading' };
    }

    let clamdWasDown = false;
    const alive = await options.clamd.ping(2000);
    if (!alive) {
      clamdWasDown = true;
      syncState = { ok: false, generation, reason: 'definitions_reloading' };
      if (!options.ensureClamdRunning) {
        return failCycle('clamd_unavailable', startedAt, generation);
      }
      let started = false;
      try {
        started = await options.ensureClamdRunning();
      } catch {
        started = false;
      }
      if (!started) {
        return failCycle('clamd_start_failed', startedAt, generation);
      }
    }

    // すでに clamd がこの bundleId を読み込み済みなら再読込不要（起動直後の最新読込も含む）
    if (!sync.changed || clamdWasDown) {
      const [ver, canaryOk] = await Promise.all([
        options.clamd.version(2000),
        options.clamd.probeCanary(sync.bundleId, 2000),
      ]);
      if (ver.ok && ver.dailyVersion === sync.dailyVersion && canaryOk) {
        hasCompletedInitialSync = true;
        syncState = { ok: true, generation, bundleId: sync.bundleId };
        if (clamdWasDown) {
          logger.log({
            severity: 'INFO',
            event: 'definitions_reloaded',
            durationMs: now() - startedAt,
          });
        }
        return { ok: true, reloaded: clamdWasDown, bundleId: sync.bundleId };
      }
    }

    syncState = { ok: false, generation, reason: 'definitions_reloading' };
    const reloadAccepted = await options.clamd.reload(5000);
    if (!reloadAccepted) {
      return failCycle('clamd_reload_rejected', startedAt, generation);
    }

    const deadline = Date.now() + reloadTimeoutMs;
    while (Date.now() <= deadline) {
      const [ver, canaryOk] = await Promise.all([
        options.clamd.version(2000),
        options.clamd.probeCanary(sync.bundleId, 2000),
      ]);
      if (ver.ok && ver.dailyVersion === sync.dailyVersion && canaryOk) {
        hasCompletedInitialSync = true;
        syncState = { ok: true, generation, bundleId: sync.bundleId };
        logger.log({
          severity: 'INFO',
          event: 'definitions_reloaded',
          durationMs: now() - startedAt,
        });
        return { ok: true, reloaded: true, bundleId: sync.bundleId };
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    return failCycle('clamd_reload_timeout', startedAt, generation);
  };

  const syncNow = (): Promise<ReloadCycleResult> => {
    if (!inFlight) {
      // 同期開始の瞬間に保留状態（503）へ移し、単調増加する同期世代を進める
      syncGeneration += 1;
      const generation = syncGeneration;
      syncState = {
        ok: false,
        generation,
        reason: hasCompletedInitialSync ? 'definitions_syncing' : 'definitions_sync_pending',
      };
      inFlight = runOnceInternal(generation).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };

  return {
    syncNow,
    getSyncState(): DefinitionSyncState {
      return syncState;
    },
    async awaitSettled(timeoutMs = 2000): Promise<DefinitionSyncState> {
      const pending = inFlight;
      if (!pending) {
        return syncState;
      }
      const outcome = await Promise.race([
        pending.then(() => 'settled' as const),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), Math.max(50, timeoutMs))),
      ]);
      if (outcome === 'timeout') {
        return { ok: false, generation: syncGeneration, reason: 'definitions_sync_in_progress' };
      }
      return syncState;
    },
    start(intervalMs: number): void {
      if (timer) return;
      void syncNow();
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
