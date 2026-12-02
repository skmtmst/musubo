import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const CVD_HEADER_BYTES = 512;
export const DEFAULT_MAX_DEFINITION_AGE_SECONDS = 24 * 60 * 60;
const MAX_FUTURE_SKEW_SECONDS = 5 * 60;

export interface ParsedCvdHeader {
  buildTimeRaw: string;
  version: number;
  signatures: number;
  functionalityLevel: number;
  issuedAtMs: number;
}

export type DefinitionFreshnessResult =
  | {
      fresh: true;
      issuedAtMs: number;
      ageSeconds: number;
      dailyVersion: number;
      mainVersion: number;
    }
  | {
      fresh: false;
      reason:
        | 'definitions_missing'
        | 'definitions_unreadable'
        | 'definitions_timestamp_invalid'
        | 'definitions_stale'
        | 'definitions_manifest_mismatch';
      ageSeconds?: number;
    };

export interface DefinitionChecker {
  check(nowMs?: number): Promise<DefinitionFreshnessResult>;
}

interface MirrorManifest {
  dailyVersion?: unknown;
  mainVersion?: unknown;
  dailyIssuedAt?: unknown;
}

/**
 * ClamAV の .cvd / .cld 先頭 512 バイトのヘッダーから実際の発行時刻と版を読む。
 * ファイルの更新日時（mtime）は使わず、署名データベース自身の時刻で鮮度を判定する。
 */
export function parseCvdHeader(headerBytes: Uint8Array): ParsedCvdHeader | null {
  if (headerBytes.byteLength < CVD_HEADER_BYTES) return null;
  const raw = Buffer.from(headerBytes.subarray(0, CVD_HEADER_BYTES))
    .toString('ascii')
    .replace(/\0+$/, '')
    .trim();
  if (!raw.startsWith('ClamAV-VDB:')) return null;
  const fields = raw.split(':');
  // 形式: ClamAV-VDB:<buildTime>:<version>:<sigs>:<fl>:<md5>:<dsig>:<builder>:<stime>
  if (fields.length < 9) return null;
  const buildTimeRaw = fields[1]?.trim() ?? '';
  const version = Number.parseInt(fields[2] ?? '', 10);
  const signatures = Number.parseInt(fields[3] ?? '', 10);
  const functionalityLevel = Number.parseInt(fields[4] ?? '', 10);
  const stimeSeconds = Number.parseInt(fields[8] ?? '', 10);
  if (!Number.isSafeInteger(version) || version < 1) return null;
  if (!Number.isSafeInteger(signatures) || signatures < 0) return null;
  if (!Number.isSafeInteger(functionalityLevel) || functionalityLevel < 0) return null;
  let issuedAtMs: number;
  if (Number.isSafeInteger(stimeSeconds) && stimeSeconds > 0) {
    issuedAtMs = stimeSeconds * 1000;
  } else {
    const parsed = Date.parse(buildTimeRaw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    issuedAtMs = parsed;
  }
  return { buildTimeRaw, version, signatures, functionalityLevel, issuedAtMs };
}

async function readDatabaseHeader(dbDir: string, baseName: 'main' | 'daily'): Promise<ParsedCvdHeader | 'missing' | 'invalid'> {
  for (const ext of ['cvd', 'cld'] as const) {
    const filePath = join(dbDir, `${baseName}.${ext}`);
    try {
      const handle = await open(filePath, 'r');
      try {
        const buf = Buffer.alloc(CVD_HEADER_BYTES);
        const { bytesRead } = await handle.read(buf, 0, CVD_HEADER_BYTES, 0);
        if (bytesRead < CVD_HEADER_BYTES) return 'invalid';
        const parsed = parseCvdHeader(buf);
        return parsed ?? 'invalid';
      } finally {
        await handle.close();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      return 'invalid';
    }
  }
  return 'missing';
}

async function readOptionalManifest(dbDir: string): Promise<MirrorManifest | null | 'invalid'> {
  try {
    const text = await readFile(join(dbDir, 'manifest.json'), 'utf8');
    const parsed = JSON.parse(text) as MirrorManifest;
    if (!parsed || typeof parsed !== 'object') return 'invalid';
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    return 'invalid';
  }
}

export function createFileSystemDefinitionChecker(options: {
  dbDir: string;
  maxAgeSeconds?: number;
}): DefinitionChecker {
  const maxAgeSeconds = options.maxAgeSeconds ?? DEFAULT_MAX_DEFINITION_AGE_SECONDS;
  return {
    async check(nowMs = Date.now()): Promise<DefinitionFreshnessResult> {
      const [mainHeader, dailyHeader, manifest] = await Promise.all([
        readDatabaseHeader(options.dbDir, 'main'),
        readDatabaseHeader(options.dbDir, 'daily'),
        readOptionalManifest(options.dbDir),
      ]);
      if (mainHeader === 'missing' || dailyHeader === 'missing') {
        return { fresh: false, reason: 'definitions_missing' };
      }
      if (mainHeader === 'invalid' || dailyHeader === 'invalid' || manifest === 'invalid') {
        return { fresh: false, reason: 'definitions_unreadable' };
      }
      if (manifest) {
        if (
          (typeof manifest.dailyVersion === 'number' && manifest.dailyVersion !== dailyHeader.version)
          || (typeof manifest.mainVersion === 'number' && manifest.mainVersion !== mainHeader.version)
        ) {
          return { fresh: false, reason: 'definitions_manifest_mismatch' };
        }
      }
      const ageSeconds = (nowMs - dailyHeader.issuedAtMs) / 1000;
      if (!Number.isFinite(ageSeconds) || ageSeconds < -MAX_FUTURE_SKEW_SECONDS) {
        return { fresh: false, reason: 'definitions_timestamp_invalid' };
      }
      if (ageSeconds > maxAgeSeconds) {
        return { fresh: false, reason: 'definitions_stale', ageSeconds };
      }
      return {
        fresh: true,
        issuedAtMs: dailyHeader.issuedAtMs,
        ageSeconds: Math.max(0, ageSeconds),
        dailyVersion: dailyHeader.version,
        mainVersion: mainHeader.version,
      };
    },
  };
}
