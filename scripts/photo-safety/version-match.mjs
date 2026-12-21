/**
 * 検証環境の写真ごとの安全確認で使う R2 版一致判定（純粋関数）。
 *
 * - 第 1 段階（evaluateInventoryMetadataMatch）:
 *   D1 正本の期待メタデータ（サイズ・MIME・派生キー・review_version）と
 *   元の信頼できる版情報（photo_safety_rechecks の整合済み期待 ETag、または
 *   original の content_hash と R2 checksums.sha256）を現時点の R2 head 結果と照合する。
 *   元の版との一致を証明できない場合は unverified_origin（safeToProceed: false）として
 *   自動処置を止める。欠落や不一致も必ず安全側（safeToProceed: false）へ倒す。
 * - 第 2 段階（evaluateActionVersionMatch）:
 *   第 1 段階で元の版確認済み（originVerified: true）の期待版（etag / size / sha256?）と
 *   処置直前の R2 head 結果を照合する。未確認・欠落・不一致は必ず安全側へ倒す。
 *
 * 応答オブジェクトには R2 キー・URL などの保存場所を含めない。
 */

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function normalizeEtag(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^"|"$/g, '').trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeByteSize(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeMime(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.split(';')[0].trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function normalizeKey(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeSha256(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return SHA256_HEX_RE.test(normalized) ? normalized : null;
}

/**
 * 第 1 段階：D1 期待メタデータ＋元の信頼できる版情報 vs 現時点 R2 実体の照合。
 *
 * @param {{
 *   kind: 'original' | 'review' | 'public',
 *   keyState: 'resolved' | 'absent' | 'unresolved',
 *   resolvedKey?: string | null,
 *   expected: {
 *     key?: string | null,
 *     byteSize?: number | null,
 *     contentType?: string | null,
 *     reviewVersion?: number | null,
 *     derivativeSourceVersion?: number | null,
 *     trustedOrigin?: {
 *       etag?: string | null,
 *       recheckKey?: string | null,
 *       originalKey?: string | null,
 *       recheckOriginalKey?: string | null,
 *       originalContentHash?: string | null,
 *       recheckOriginalHash?: string | null,
 *     } | null,
 *   } | null,
 *   actual: {
 *     etag?: string | null,
 *     size?: number | null,
 *     contentType?: string | null,
 *     sha256?: string | null,
 *   } | null,
 * }} input
 */
export function evaluateInventoryMetadataMatch(input) {
  const { kind, keyState, resolvedKey, expected, actual } = input;

  if (keyState === 'unresolved') {
    return { status: 'unresolved_key', safeToProceed: false, originVerified: false, version: null };
  }

  if (keyState === 'absent') {
    if (kind === 'original') {
      return { status: 'expected_missing', safeToProceed: false, originVerified: false, version: null };
    }
    const hasExpectedDerivative = Boolean(
      expected &&
        (normalizeKey(expected.key) !== null ||
          normalizeByteSize(expected.byteSize) !== null ||
          normalizeMime(expected.contentType) !== null ||
          expected.derivativeSourceVersion != null ||
          normalizeKey(expected.trustedOrigin?.recheckKey) !== null ||
          normalizeEtag(expected.trustedOrigin?.etag) !== null),
    );
    if (hasExpectedDerivative) {
      return { status: 'mismatch', safeToProceed: false, originVerified: false, version: null };
    }
    return { status: 'not_applicable', safeToProceed: true, originVerified: true, version: null };
  }

  if (actual === null) {
    return { status: 'object_missing', safeToProceed: false, originVerified: false, version: null };
  }

  const actualEtag = normalizeEtag(actual?.etag);
  const actualSize = normalizeByteSize(actual?.size);
  if (actualEtag === null || actualSize === null) {
    return { status: 'metadata_missing', safeToProceed: false, originVerified: false, version: null };
  }
  const observedVersion = { etag: actualEtag, size: actualSize, originVerified: false };

  if (!expected) {
    return { status: 'expected_missing', safeToProceed: false, originVerified: false, version: observedVersion };
  }

  const expectedKey = normalizeKey(expected.key);
  const expectedSize = normalizeByteSize(expected.byteSize);
  const expectedMime = normalizeMime(expected.contentType);
  const currentKey = normalizeKey(resolvedKey);

  if (kind !== 'original') {
    if (
      !Number.isSafeInteger(expected.reviewVersion) ||
      expected.reviewVersion <= 0 ||
      !Number.isSafeInteger(expected.derivativeSourceVersion) ||
      expected.derivativeSourceVersion <= 0
    ) {
      return { status: 'expected_missing', safeToProceed: false, originVerified: false, version: observedVersion };
    }
    if (expected.derivativeSourceVersion !== expected.reviewVersion) {
      return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
    }
  }

  if (expectedKey === null || expectedSize === null || expectedMime === null || currentKey === null) {
    return { status: 'expected_missing', safeToProceed: false, originVerified: false, version: observedVersion };
  }

  if (expectedKey !== currentKey) {
    return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
  }

  if (actualSize !== expectedSize) {
    return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
  }

  const actualMime = normalizeMime(actual.contentType);
  if (actualMime === null) {
    return { status: 'metadata_missing', safeToProceed: false, originVerified: false, version: observedVersion };
  }
  if (actualMime !== expectedMime) {
    return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
  }

  const trustedOrigin = expected.trustedOrigin ?? null;
  const recheckKey = normalizeKey(trustedOrigin?.recheckKey);
  const originalKey = normalizeKey(trustedOrigin?.originalKey);
  const recheckOriginalKey = normalizeKey(trustedOrigin?.recheckOriginalKey);
  const recheckEtag = normalizeEtag(trustedOrigin?.etag);
  const originalContentHash = normalizeSha256(trustedOrigin?.originalContentHash);
  const recheckOriginalHash = normalizeSha256(trustedOrigin?.recheckOriginalHash);
  const actualSha256 = normalizeSha256(actual.sha256);

  if (recheckKey !== null && recheckKey !== currentKey) {
    return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
  }

  if (kind === 'original' && originalKey !== null && originalKey !== currentKey) {
    return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
  }

  if (trustedOrigin?.recheckOriginalKey != null) {
    if (recheckOriginalKey === null || originalKey === null || recheckOriginalKey !== originalKey) {
      return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
    }
  }

  if (trustedOrigin?.recheckOriginalHash != null) {
    if (recheckOriginalHash === null || originalContentHash === null || recheckOriginalHash !== originalContentHash) {
      return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
    }
  }

  if (kind === 'original' && originalContentHash !== null && actual.sha256 != null) {
    if (actualSha256 === null || actualSha256 !== originalContentHash) {
      return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
    }
  }

  let verifiedByEtag = false;
  if (recheckEtag !== null) {
    const recheckBacked =
      recheckKey !== null &&
      recheckKey === currentKey &&
      originalKey !== null &&
      recheckOriginalKey !== null &&
      recheckOriginalKey === originalKey &&
      (kind !== 'original' || originalKey === currentKey) &&
      originalContentHash !== null &&
      recheckOriginalHash !== null &&
      recheckOriginalHash === originalContentHash;
    if (recheckBacked) {
      if (actualEtag !== recheckEtag) {
        return { status: 'mismatch', safeToProceed: false, originVerified: false, version: observedVersion };
      }
      verifiedByEtag = true;
    }
  }

  const verifiedBySha256 =
    kind === 'original' &&
    originalContentHash !== null &&
    actualSha256 !== null &&
    actualSha256 === originalContentHash;

  if (!verifiedByEtag && !verifiedBySha256) {
    return {
      status: 'unverified_origin',
      safeToProceed: false,
      originVerified: false,
      version: observedVersion,
    };
  }

  const verifiedVersion = verifiedBySha256
    ? { etag: actualEtag, size: actualSize, originVerified: true, sha256: actualSha256 }
    : { etag: actualEtag, size: actualSize, originVerified: true };

  return {
    status: 'match',
    safeToProceed: true,
    originVerified: true,
    version: verifiedVersion,
  };
}

/**
 * 第 2 段階：元の版確認済み期待版（etag / size / sha256?） vs 処置直前 R2 実体の照合。
 *
 * @param {{
 *   expected: { etag?: string | null, size?: number | null, originVerified?: boolean, sha256?: string | null } | null | undefined,
 *   actual: { etag?: string | null, size?: number | null, sha256?: string | null } | null | undefined,
 * }} input
 */
export function evaluateActionVersionMatch(input) {
  if (!input.expected || typeof input.expected !== 'object') {
    return { status: 'expected_version_missing', safeToProceed: false };
  }

  if (input.expected.originVerified !== true) {
    return { status: 'origin_unverified', safeToProceed: false };
  }

  const expectedEtag = normalizeEtag(input.expected.etag);
  const expectedSize = normalizeByteSize(input.expected.size);
  const expectsSha256 = input.expected.sha256 !== undefined && input.expected.sha256 !== null;
  const expectedSha256 = expectsSha256 ? normalizeSha256(input.expected.sha256) : null;
  if (expectedEtag === null || expectedSize === null || (expectsSha256 && expectedSha256 === null)) {
    return { status: 'expected_version_missing', safeToProceed: false };
  }

  if (input.actual === null) {
    return { status: 'actual_object_missing', safeToProceed: false };
  }

  const actualEtag = normalizeEtag(input.actual?.etag);
  const actualSize = normalizeByteSize(input.actual?.size);
  const actualSha256 = expectsSha256 ? normalizeSha256(input.actual?.sha256) : null;
  if (actualEtag === null || actualSize === null || (expectsSha256 && actualSha256 === null)) {
    return { status: 'actual_metadata_missing', safeToProceed: false };
  }

  if (
    actualEtag !== expectedEtag ||
    actualSize !== expectedSize ||
    (expectsSha256 && actualSha256 !== expectedSha256)
  ) {
    return { status: 'version_mismatch', safeToProceed: false };
  }

  return { status: 'version_matched', safeToProceed: true };
}
