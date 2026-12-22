import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { ClamdClient } from './clamd-client.js';
import type { DefinitionChecker, DefinitionFreshnessResult } from './definitions.js';
import {
  DEFAULT_IMAGE_CHECK_TIMEOUT_MS,
  verifyImageIntegrityAsync,
  type ImageIntegrityResult,
} from './image-check.js';
import { createJsonLogger, type SafeLogger } from './logger.js';
import type { DefinitionSyncStatusProvider } from './reloader.js';

export const DEFAULT_MAX_SCAN_BYTES = 8 * 1024 * 1024;
export const DEFAULT_SCAN_TIMEOUT_MS = 25_000;

export interface ScannerServerOptions {
  bearerToken: string;
  clamd: ClamdClient;
  definitions: DefinitionChecker;
  syncStatus?: DefinitionSyncStatusProvider;
  maxBytes?: number;
  scanTimeoutMs?: number;
  imageCheckTimeoutMs?: number;
  imageIntegrityChecker?: (bytes: Uint8Array, mimeType: string | null) => Promise<ImageIntegrityResult>;
  logger?: SafeLogger;
  now?: () => number;
}

type VerifiedRuntimeDefinitions =
  | {
      ok: true;
      ageSeconds: number;
      mainVersion: number;
      dailyVersion: number;
      bytecodeVersion: number;
      bundleId: string;
      releaseId?: string;
      syncGeneration?: number;
    }
  | { ok: false; reason: string; ageSeconds?: number };

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.byteLength !== bufB.byteLength) {
    // 長さの違いによるタイミング差を小さくするため同長のダミー比較も通す
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function verifyBearer(headerValue: string | undefined, expectedToken: string): boolean {
  if (!headerValue || !expectedToken) return false;
  const prefix = 'Bearer ';
  if (!headerValue.startsWith(prefix)) return false;
  const presented = headerValue.slice(prefix.length).trim();
  if (!presented) return false;
  return constantTimeEquals(presented, expectedToken);
}

function parsePositiveIntegerHeader(value: string | string[] | undefined): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
  return parsed;
}

function normalizeMime(value: string | string[] | undefined): string | null {
  if (typeof value !== 'string') return null;
  const base = value.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return base.length > 0 ? base : null;
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
}

type ReadBodyResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: 'too_large' | 'read_aborted' };

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<ReadBodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (result: ReadBodyResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        chunks.length = 0;
        req.resume();
        finish({ ok: false, code: 'too_large' });
        return;
      }
      chunks.push(buf);
    });
    req.once('end', () => {
      if (settled) return;
      finish({ ok: true, bytes: Buffer.concat(chunks, total) });
    });
    req.once('aborted', () => {
      chunks.length = 0;
      finish({ ok: false, code: 'read_aborted' });
    });
    req.once('error', () => {
      chunks.length = 0;
      finish({ ok: false, code: 'read_aborted' });
    });
  });
}

function pathnameOf(rawUrl: string | undefined): string {
  if (!rawUrl) return '/';
  const queryIndex = rawUrl.indexOf('?');
  return queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;
}

/**
 * 同期失敗が継続していないことを確認したうえで、ディスク上の定義一式（main / daily / bytecode）の
 * 鮮度を確認し、clamd の VERSION（daily 版）と bundleId canary 署名の両方で
 * 一式すべてが実際にメモリへ読み込み完了していることを確かめる。
 */
async function verifyLoadedDefinitions(
  clamd: ClamdClient,
  definitions: DefinitionChecker,
  nowMs: number,
  syncStatus?: DefinitionSyncStatusProvider,
): Promise<VerifiedRuntimeDefinitions> {
  const beforeSync = syncStatus?.getSyncState();
  if (beforeSync && !beforeSync.ok) {
    return { ok: false, reason: beforeSync.reason };
  }
  const diskDefs: DefinitionFreshnessResult = await definitions.check(nowMs);
  if (!diskDefs.fresh) {
    return { ok: false, reason: diskDefs.reason, ageSeconds: diskDefs.ageSeconds };
  }
  if (beforeSync?.ok && beforeSync.bundleId && beforeSync.bundleId !== diskDefs.bundleId) {
    return { ok: false, reason: 'definitions_bundle_mismatch', ageSeconds: diskDefs.ageSeconds };
  }
  const [clamdVersion, canaryLoaded] = await Promise.all([
    clamd.version(2000),
    clamd.probeCanary(diskDefs.bundleId, 2000),
  ]);
  if (!clamdVersion.ok) {
    return { ok: false, reason: clamdVersion.reason, ageSeconds: diskDefs.ageSeconds };
  }
  if (clamdVersion.dailyVersion !== diskDefs.dailyVersion) {
    return { ok: false, reason: 'definitions_version_mismatch', ageSeconds: diskDefs.ageSeconds };
  }
  if (!canaryLoaded) {
    return { ok: false, reason: 'definitions_bundle_mismatch', ageSeconds: diskDefs.ageSeconds };
  }
  if (syncStatus) {
    const afterSync = syncStatus.getSyncState();
    if (!afterSync.ok) {
      return { ok: false, reason: afterSync.reason, ageSeconds: diskDefs.ageSeconds };
    }
    if (beforeSync && afterSync.generation !== beforeSync.generation) {
      return { ok: false, reason: 'definitions_sync_changed', ageSeconds: diskDefs.ageSeconds };
    }
    if (afterSync.bundleId && afterSync.bundleId !== diskDefs.bundleId) {
      return { ok: false, reason: 'definitions_bundle_mismatch', ageSeconds: diskDefs.ageSeconds };
    }
  }
  return {
    ok: true,
    ageSeconds: diskDefs.ageSeconds,
    mainVersion: diskDefs.mainVersion,
    dailyVersion: diskDefs.dailyVersion,
    bytecodeVersion: diskDefs.bytecodeVersion,
    bundleId: diskDefs.bundleId,
    ...(diskDefs.releaseId ? { releaseId: diskDefs.releaseId } : {}),
    ...(beforeSync ? { syncGeneration: beforeSync.generation } : {}),
  };
}

export function createScannerServer(options: ScannerServerOptions): Server {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SCAN_BYTES;
  const scanTimeoutMs = options.scanTimeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS;
  const imageCheckTimeoutMs =
    options.imageCheckTimeoutMs ?? Math.min(scanTimeoutMs, DEFAULT_IMAGE_CHECK_TIMEOUT_MS);
  const checkImageIntegrity =
    options.imageIntegrityChecker
    ?? ((bytes: Uint8Array, mimeType: string | null) =>
      verifyImageIntegrityAsync(bytes, mimeType, { timeoutMs: imageCheckTimeoutMs }));
  const logger = options.logger ?? createJsonLogger();
  const now = options.now ?? (() => Date.now());

  return createServer(async (req, res) => {
    const startedAt = now();
    const path = pathnameOf(req.url);
    const method = req.method ?? 'GET';

    if (path === '/healthz') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    if (path === '/readyz') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      const readyStartSync = options.syncStatus?.getSyncState();
      const [alive, verified] = await Promise.all([
        options.clamd.ping(2000),
        verifyLoadedDefinitions(options.clamd, options.definitions, now(), options.syncStatus),
      ]);
      const readyEndSync = options.syncStatus?.getSyncState();
      const syncFailureReason =
        readyStartSync && !readyStartSync.ok
          ? readyStartSync.reason
          : readyEndSync && !readyEndSync.ok
            ? readyEndSync.reason
            : readyStartSync && readyEndSync && readyEndSync.generation !== readyStartSync.generation
              ? 'definitions_sync_changed'
              : null;
      if (!alive || !verified.ok || syncFailureReason !== null) {
        sendJson(res, 503, {
          status: 'not_ready',
          clamd: alive ? 'ok' : 'unavailable',
          definitions: syncFailureReason ?? (verified.ok ? 'fresh' : verified.reason),
        });
        return;
      }
      sendJson(res, 200, {
        status: 'ready',
        definitionAgeSeconds: Math.round(verified.ageSeconds),
        mainVersion: verified.mainVersion,
        dailyVersion: verified.dailyVersion,
        bytecodeVersion: verified.bytecodeVersion,
        ...(verified.releaseId ? { releaseId: verified.releaseId, bundleId: verified.bundleId } : {}),
      });
      return;
    }

    if (path !== '/scan') {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    if (method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' });
      return;
    }

    if (!verifyBearer(req.headers.authorization, options.bearerToken)) {
      req.resume();
      logger.log({
        severity: 'WARNING',
        event: 'scan_rejected',
        httpStatus: 401,
        verdict: 'error',
        durationMs: now() - startedAt,
        reason: 'unauthorized',
      });
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    const declaredSize = parsePositiveIntegerHeader(req.headers['x-file-scan-size']);
    if (declaredSize === null) {
      req.resume();
      logger.log({
        severity: 'WARNING',
        event: 'scan_rejected',
        httpStatus: 400,
        verdict: 'error',
        durationMs: now() - startedAt,
        reason: 'invalid_size_header',
      });
      sendJson(res, 400, { error: 'invalid_size_header' });
      return;
    }

    if (declaredSize > maxBytes) {
      req.resume();
      logger.log({
        severity: 'WARNING',
        event: 'scan_rejected',
        httpStatus: 413,
        verdict: 'error',
        durationMs: now() - startedAt,
        bytes: declaredSize,
        reason: 'payload_too_large',
      });
      sendJson(res, 413, { error: 'payload_too_large' });
      return;
    }

    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const contentLength = parsePositiveIntegerHeader(contentLengthHeader);
      if (contentLength === null) {
        req.resume();
        sendJson(res, 400, { error: 'invalid_content_length' });
        return;
      }
      if (contentLength > maxBytes) {
        req.resume();
        sendJson(res, 413, { error: 'payload_too_large' });
        return;
      }
      if (contentLength !== declaredSize) {
        req.resume();
        logger.log({
          severity: 'WARNING',
          event: 'scan_rejected',
          httpStatus: 400,
          verdict: 'error',
          durationMs: now() - startedAt,
          reason: 'size_mismatch',
        });
        sendJson(res, 400, { error: 'size_mismatch' });
        return;
      }
    }

    const headerMime = normalizeMime(req.headers['x-file-scan-mime']);
    const contentType = normalizeMime(req.headers['content-type']);
    if (headerMime && contentType && headerMime !== contentType) {
      req.resume();
      logger.log({
        severity: 'WARNING',
        event: 'scan_rejected',
        httpStatus: 400,
        verdict: 'error',
        durationMs: now() - startedAt,
        reason: 'mime_mismatch',
      });
      sendJson(res, 400, { error: 'mime_mismatch' });
      return;
    }
    const effectiveMime = headerMime ?? contentType;

    const bodyResult = await readBoundedBody(req, maxBytes);
    if (!bodyResult.ok) {
      const status = bodyResult.code === 'too_large' ? 413 : 400;
      logger.log({
        severity: 'WARNING',
        event: 'scan_rejected',
        httpStatus: status,
        verdict: 'error',
        durationMs: now() - startedAt,
        reason: bodyResult.code,
      });
      sendJson(res, status, { error: bodyResult.code });
      return;
    }

    const payload = bodyResult.bytes;
    try {
      if (payload.byteLength === 0 || payload.byteLength !== declaredSize) {
        logger.log({
          severity: 'WARNING',
          event: 'scan_rejected',
          httpStatus: 400,
          verdict: 'error',
          durationMs: now() - startedAt,
          bytes: payload.byteLength,
          reason: 'size_mismatch',
        });
        sendJson(res, 400, { error: 'size_mismatch' });
        return;
      }

      const verified = await verifyLoadedDefinitions(options.clamd, options.definitions, now(), options.syncStatus);
      if (!verified.ok) {
        logger.log({
          severity: 'ERROR',
          event: 'scan_unavailable',
          httpStatus: 503,
          verdict: 'error',
          durationMs: now() - startedAt,
          definitionAgeSeconds: verified.ageSeconds,
          reason: verified.reason,
        });
        sendJson(res, 503, { error: verified.reason });
        return;
      }

      const scanResult = await options.clamd.scanBuffer(payload, scanTimeoutMs);
      if (scanResult.status === 'infected') {
        logger.log({
          severity: 'WARNING',
          event: 'scan_completed',
          httpStatus: 200,
          verdict: 'quarantined',
          durationMs: now() - startedAt,
          definitionAgeSeconds: verified.ageSeconds,
          bytes: payload.byteLength,
        });
        sendJson(res, 200, { verdict: 'quarantined' });
        return;
      }

      if (scanResult.status === 'timeout') {
        logger.log({
          severity: 'ERROR',
          event: 'scan_failed',
          httpStatus: 504,
          verdict: 'error',
          durationMs: now() - startedAt,
          definitionAgeSeconds: verified.ageSeconds,
          bytes: payload.byteLength,
          reason: 'scan_timeout',
        });
        sendJson(res, 504, { error: 'scan_timeout' });
        return;
      }

      if (scanResult.status !== 'clean') {
        logger.log({
          severity: 'ERROR',
          event: 'scan_failed',
          httpStatus: 503,
          verdict: 'error',
          durationMs: now() - startedAt,
          definitionAgeSeconds: verified.ageSeconds,
          bytes: payload.byteLength,
          reason: scanResult.reason,
        });
        sendJson(res, 503, { error: 'scan_failed' });
        return;
      }

      const integrity = await checkImageIntegrity(payload, effectiveMime);
      if (!integrity.ok) {
        const status =
          integrity.reason === 'unsupported_image_format'
            ? 415
            : integrity.reason === 'image_limits_exceeded'
              ? 413
              : 422;
        logger.log({
          severity: 'WARNING',
          event: 'scan_rejected',
          httpStatus: status,
          verdict: 'error',
          durationMs: now() - startedAt,
          definitionAgeSeconds: verified.ageSeconds,
          bytes: payload.byteLength,
          reason: integrity.reason,
        });
        sendJson(res, status, { error: integrity.reason });
        return;
      }

      // clean を返す直前にも開始時の同期世代・同期状態・定義版を再確認し、
      // 同期開始・世代変化・切替・失敗があれば必ず 503（fail-closed）にする
      const midSync = options.syncStatus?.getSyncState();
      if (midSync && !midSync.ok) {
        logger.log({
          severity: 'ERROR',
          event: 'scan_unavailable',
          httpStatus: 503,
          verdict: 'error',
          durationMs: now() - startedAt,
          definitionAgeSeconds: verified.ageSeconds,
          bytes: payload.byteLength,
          reason: midSync.reason,
        });
        sendJson(res, 503, { error: midSync.reason });
        return;
      }
      if (midSync && verified.syncGeneration !== undefined && midSync.generation !== verified.syncGeneration) {
        logger.log({
          severity: 'ERROR',
          event: 'scan_unavailable',
          httpStatus: 503,
          verdict: 'error',
          durationMs: now() - startedAt,
          definitionAgeSeconds: verified.ageSeconds,
          bytes: payload.byteLength,
          reason: 'definitions_sync_changed',
        });
        sendJson(res, 503, { error: 'definitions_sync_changed' });
        return;
      }

      const postVerified = await verifyLoadedDefinitions(options.clamd, options.definitions, now(), options.syncStatus);
      const finalSync = options.syncStatus?.getSyncState();
      const postReason = !postVerified.ok
        ? postVerified.reason
        : finalSync && !finalSync.ok
          ? finalSync.reason
          : verified.syncGeneration !== undefined
              && (postVerified.syncGeneration !== verified.syncGeneration
                || (finalSync && finalSync.generation !== verified.syncGeneration))
            ? 'definitions_sync_changed'
            : postVerified.bundleId !== verified.bundleId
              ? 'definitions_changed_during_scan'
              : null;
      if (postReason !== null || !postVerified.ok) {
        const errorCode = postReason ?? 'definitions_sync_changed';
        logger.log({
          severity: 'ERROR',
          event: 'scan_unavailable',
          httpStatus: 503,
          verdict: 'error',
          durationMs: now() - startedAt,
          definitionAgeSeconds: postVerified.ageSeconds ?? verified.ageSeconds,
          bytes: payload.byteLength,
          reason: errorCode,
        });
        sendJson(res, 503, { error: errorCode });
        return;
      }

      logger.log({
        severity: 'INFO',
        event: 'scan_completed',
        httpStatus: 200,
        verdict: 'clean',
        durationMs: now() - startedAt,
        definitionAgeSeconds: postVerified.ageSeconds,
        bytes: payload.byteLength,
      });
      sendJson(res, 200, { verdict: 'clean' });
    } finally {
      // メモリ上の画像バイト列を処理完了・中断時に即時消去する
      payload.fill(0);
    }
  });
}
