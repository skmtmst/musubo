import { createHash } from 'node:crypto';
import { open, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const CVD_HEADER_BYTES = 512;
export const DEFAULT_MAX_DEFINITION_AGE_SECONDS = 24 * 60 * 60;
export const CUSTOM_DEFINITION_FILE_PATTERN = /^custom-[a-z0-9][a-z0-9._-]{0,47}\.(?:ndb|hdb)$/;
const MAX_FUTURE_SKEW_SECONDS = 5 * 60;

export interface ParsedCvdHeader {
  buildTimeRaw: string;
  version: number;
  signatures: number;
  functionalityLevel: number;
  issuedAtMs: number;
  rawHeader: Buffer;
}

export type DefinitionFreshnessResult =
  | {
      fresh: true;
      issuedAtMs: number;
      ageSeconds: number;
      mainVersion: number;
      dailyVersion: number;
      bytecodeVersion: number;
      bundleId: string;
      releaseId?: string;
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
  releaseId?: unknown;
  mainVersion?: unknown;
  dailyVersion?: unknown;
  bytecodeVersion?: unknown;
  dailyIssuedAt?: unknown;
  files?: Record<string, { sha256?: unknown; bytes?: unknown }>;
}

export function buildCanaryPayload(bundleId: string): Buffer {
  return Buffer.from(`CLAMAV-BUNDLE-CANARY-${bundleId}`, 'ascii');
}

export function buildCanaryNdbLine(bundleId: string): string {
  const hex = buildCanaryPayload(bundleId).toString('hex');
  return `ReleaseCanary.${bundleId}:0:*:${hex}\n`;
}

export function matchesCanarySignature(signature: string, bundleId: string): boolean {
  const expected = `ReleaseCanary.${bundleId}`;
  return signature === expected || signature === `${expected}.UNOFFICIAL`;
}

export function computeBundleId(
  main: ParsedCvdHeader,
  daily: ParsedCvdHeader,
  bytecode: ParsedCvdHeader,
  releaseId?: string,
  customFileDigests?: ReadonlyArray<{ name: string; sha256: string }>,
): string {
  const hash = createHash('sha256')
    .update(main.rawHeader)
    .update(daily.rawHeader)
    .update(bytecode.rawHeader);
  if (releaseId) {
    hash.update('\0').update(releaseId);
  }
  if (customFileDigests && customFileDigests.length > 0) {
    for (const item of customFileDigests) {
      hash.update('\0custom:').update(item.name).update('=').update(item.sha256);
    }
  }
  const digest = hash.digest('hex').slice(0, 12);
  return `m${main.version}-d${daily.version}-b${bytecode.version}-${digest}`;
}

/**
 * ClamAV の .cvd / .cld 先頭 512 バイトのヘッダーから実際の発行時刻と版を読む。
 * ファイルの更新日時（mtime）は使わず、署名データベース自身の時刻で鮮度を判定する。
 */
export function parseCvdHeader(headerBytes: Uint8Array): ParsedCvdHeader | null {
  if (headerBytes.byteLength < CVD_HEADER_BYTES) return null;
  const rawHeader = Buffer.from(headerBytes.subarray(0, CVD_HEADER_BYTES));
  const raw = rawHeader.toString('ascii').replace(/\0+$/, '').trim();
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
  return { buildTimeRaw, version, signatures, functionalityLevel, issuedAtMs, rawHeader };
}

async function readDatabaseHeader(
  dbDir: string,
  baseName: 'main' | 'daily' | 'bytecode',
): Promise<ParsedCvdHeader | 'missing' | 'invalid'> {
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

async function readCustomDefinitionDigests(
  dbDir: string,
): Promise<Array<{ name: string; sha256: string; bytes: number }> | 'invalid'> {
  let entries: string[];
  try {
    entries = await readdir(dbDir);
  } catch {
    return 'invalid';
  }
  const customNames = entries.filter((name) => CUSTOM_DEFINITION_FILE_PATTERN.test(name)).sort();
  const out: Array<{ name: string; sha256: string; bytes: number }> = [];
  for (const name of customNames) {
    try {
      const data = await readFile(join(dbDir, name));
      out.push({
        name,
        sha256: createHash('sha256').update(data).digest('hex'),
        bytes: data.byteLength,
      });
    } catch {
      return 'invalid';
    }
  }
  return out;
}

export function createFileSystemDefinitionChecker(options: {
  dbDir: string;
  maxAgeSeconds?: number;
}): DefinitionChecker {
  const maxAgeSeconds = options.maxAgeSeconds ?? DEFAULT_MAX_DEFINITION_AGE_SECONDS;
  return {
    async check(nowMs = Date.now()): Promise<DefinitionFreshnessResult> {
      const [mainHeader, dailyHeader, bytecodeHeader, manifest, customDigests] = await Promise.all([
        readDatabaseHeader(options.dbDir, 'main'),
        readDatabaseHeader(options.dbDir, 'daily'),
        readDatabaseHeader(options.dbDir, 'bytecode'),
        readOptionalManifest(options.dbDir),
        readCustomDefinitionDigests(options.dbDir),
      ]);
      if (mainHeader === 'missing' || dailyHeader === 'missing' || bytecodeHeader === 'missing') {
        return { fresh: false, reason: 'definitions_missing' };
      }
      if (
        mainHeader === 'invalid'
        || dailyHeader === 'invalid'
        || bytecodeHeader === 'invalid'
        || manifest === 'invalid'
        || customDigests === 'invalid'
      ) {
        return { fresh: false, reason: 'definitions_unreadable' };
      }
      if (manifest) {
        if (
          (typeof manifest.dailyVersion === 'number' && manifest.dailyVersion !== dailyHeader.version)
          || (typeof manifest.mainVersion === 'number' && manifest.mainVersion !== mainHeader.version)
          || (typeof manifest.bytecodeVersion === 'number' && manifest.bytecodeVersion !== bytecodeHeader.version)
        ) {
          return { fresh: false, reason: 'definitions_manifest_mismatch' };
        }
        if (manifest.files && typeof manifest.files === 'object') {
          const customMap = new Map(customDigests.map((item) => [item.name, item]));
          for (const [name, meta] of Object.entries(manifest.files)) {
            if (!CUSTOM_DEFINITION_FILE_PATTERN.test(name)) continue;
            const actual = customMap.get(name);
            if (!actual || actual.sha256 !== meta?.sha256 || actual.bytes !== meta?.bytes) {
              return { fresh: false, reason: 'definitions_manifest_mismatch' };
            }
          }
        }
      }
      const ageSeconds = (nowMs - dailyHeader.issuedAtMs) / 1000;
      if (!Number.isFinite(ageSeconds) || ageSeconds < -MAX_FUTURE_SKEW_SECONDS) {
        return { fresh: false, reason: 'definitions_timestamp_invalid' };
      }
      if (ageSeconds > maxAgeSeconds) {
        return { fresh: false, reason: 'definitions_stale', ageSeconds };
      }
      const releaseId =
        manifest && typeof manifest.releaseId === 'string' && manifest.releaseId.trim().length > 0
          ? manifest.releaseId.trim()
          : undefined;
      return {
        fresh: true,
        issuedAtMs: dailyHeader.issuedAtMs,
        ageSeconds: Math.max(0, ageSeconds),
        mainVersion: mainHeader.version,
        dailyVersion: dailyHeader.version,
        bytecodeVersion: bytecodeHeader.version,
        bundleId: computeBundleId(mainHeader, dailyHeader, bytecodeHeader, releaseId, customDigests),
        ...(releaseId ? { releaseId } : {}),
      };
    },
  };
}
