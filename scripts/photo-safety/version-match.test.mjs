import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  evaluateActionVersionMatch,
  evaluateInventoryMetadataMatch,
} from './version-match.mjs';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

test('stage 1 matches original photo when trusted recheck ETag and D1 metadata agree without leaking keys', () => {
  const res = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/secret-path.jpg',
    expected: {
      key: 'nen-photo-original/secret-path.jpg',
      byteSize: 2048,
      contentType: 'image/jpeg',
      trustedOrigin: {
        etag: '"etag-v1"',
        recheckKey: 'nen-photo-original/secret-path.jpg',
        originalKey: 'nen-photo-original/secret-path.jpg',
        recheckOriginalKey: 'nen-photo-original/secret-path.jpg',
        originalContentHash: HASH_A,
        recheckOriginalHash: HASH_A,
      },
    },
    actual: {
      etag: '"etag-v1"',
      size: 2048,
      contentType: 'image/jpeg; charset=binary',
    },
  });
  assert.deepEqual(res, {
    status: 'match',
    safeToProceed: true,
    originVerified: true,
    version: { etag: 'etag-v1', size: 2048, originVerified: true },
  });
  assert.equal(JSON.stringify(res).includes('secret-path'), false);
});

test('stage 1 matches original photo when content_hash matches R2 head sha256 checksum', () => {
  const res = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: {
      key: 'nen-photo-original/p1.jpg',
      byteSize: 2048,
      contentType: 'image/jpeg',
      trustedOrigin: {
        originalContentHash: HASH_A,
      },
    },
    actual: {
      etag: 'etag-sha',
      size: 2048,
      contentType: 'image/jpeg',
      sha256: HASH_A.toUpperCase(),
    },
  });
  assert.deepEqual(res, {
    status: 'match',
    safeToProceed: true,
    originVerified: true,
    version: { etag: 'etag-sha', size: 2048, originVerified: true, sha256: HASH_A },
  });
});

test('stage 1 refuses to match when pre-inventory same-size same-MIME replacement cannot be disproved', () => {
  // 元の信頼できる版情報（記録済み ETag や R2 sha256）が無い場合は、キー・サイズ・MIME が一致しても未確認で止める
  const unverifiedOriginal = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: {
      key: 'nen-photo-original/p1.jpg',
      byteSize: 2048,
      contentType: 'image/jpeg',
      trustedOrigin: {
        originalContentHash: HASH_A,
      },
    },
    actual: {
      etag: 'etag-replaced-before-inventory',
      size: 2048,
      contentType: 'image/jpeg',
    },
  });
  assert.deepEqual(unverifiedOriginal, {
    status: 'unverified_origin',
    safeToProceed: false,
    originVerified: false,
    version: { etag: 'etag-replaced-before-inventory', size: 2048, originVerified: false },
  });

  // 棚卸し時の ETag を第 2 段階で再比較して一致しても、元の版が未確認なら自動処置を止める
  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: unverifiedOriginal.version,
      actual: { etag: 'etag-replaced-before-inventory', size: 2048 },
    }),
    { status: 'origin_unverified', safeToProceed: false },
  );

  // 元の記録済み ETag がある場合に同じキー・サイズ・MIME の別画像へ置換されていたら mismatch で検知する
  const replacedAgainstRecheckEtag = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: {
      key: 'nen-photo-original/p1.jpg',
      byteSize: 2048,
      contentType: 'image/jpeg',
      trustedOrigin: {
        etag: 'etag-original-v1',
        recheckKey: 'nen-photo-original/p1.jpg',
        originalKey: 'nen-photo-original/p1.jpg',
        recheckOriginalKey: 'nen-photo-original/p1.jpg',
        originalContentHash: HASH_A,
        recheckOriginalHash: HASH_A,
      },
    },
    actual: {
      etag: 'etag-replaced-same-size',
      size: 2048,
      contentType: 'image/jpeg',
    },
  });
  assert.equal(replacedAgainstRecheckEtag.status, 'mismatch');
  assert.equal(replacedAgainstRecheckEtag.safeToProceed, false);
  assert.equal(replacedAgainstRecheckEtag.originVerified, false);

  // 元の content_hash と R2 sha256 が異なる場合も同じキー・サイズ・MIME 置換を mismatch で検知する
  const replacedAgainstSha256 = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: {
      key: 'nen-photo-original/p1.jpg',
      byteSize: 2048,
      contentType: 'image/jpeg',
      trustedOrigin: {
        originalContentHash: HASH_A,
      },
    },
    actual: {
      etag: 'etag-replaced-same-size',
      size: 2048,
      contentType: 'image/jpeg',
      sha256: HASH_B,
    },
  });
  assert.equal(replacedAgainstSha256.status, 'mismatch');
  assert.equal(replacedAgainstSha256.safeToProceed, false);
  assert.equal(replacedAgainstSha256.originVerified, false);
});

test('stage 1 matches derivative only when review_version, key, size, MIME, original key pair, and trusted recheck ETag all agree', () => {
  const matched = evaluateInventoryMetadataMatch({
    kind: 'review',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-review/p1-v2.jpg',
    expected: {
      key: 'nen-photo-review/p1-v2.jpg',
      byteSize: 512,
      contentType: 'image/jpeg',
      reviewVersion: 2,
      derivativeSourceVersion: 2,
      trustedOrigin: {
        etag: 'rev-etag-2',
        recheckKey: 'nen-photo-review/p1-v2.jpg',
        originalKey: 'nen-photo-original/p1-secret.jpg',
        recheckOriginalKey: 'nen-photo-original/p1-secret.jpg',
        originalContentHash: HASH_A,
        recheckOriginalHash: HASH_A,
      },
    },
    actual: { etag: 'rev-etag-2', size: 512, contentType: 'image/jpeg' },
  });
  assert.equal(matched.status, 'match');
  assert.equal(matched.safeToProceed, true);
  assert.equal(matched.originVerified, true);
  assert.equal(JSON.stringify(matched).includes('p1-secret'), false);

  // 再確認時の原本キーまたは現在の原本キーが欠けている派生 ETag は通さない
  for (const missingKeys of [
    {
      etag: 'rev-etag-2',
      recheckKey: 'nen-photo-review/p1-v2.jpg',
      originalContentHash: HASH_A,
      recheckOriginalHash: HASH_A,
    },
    {
      etag: 'rev-etag-2',
      recheckKey: 'nen-photo-review/p1-v2.jpg',
      originalKey: 'nen-photo-original/p1.jpg',
      originalContentHash: HASH_A,
      recheckOriginalHash: HASH_A,
    },
    {
      etag: 'rev-etag-2',
      recheckKey: 'nen-photo-review/p1-v2.jpg',
      recheckOriginalKey: 'nen-photo-original/p1.jpg',
      originalContentHash: HASH_A,
      recheckOriginalHash: HASH_A,
    },
    {
      etag: 'rev-etag-2',
      recheckKey: 'nen-photo-review/p1-v2.jpg',
      originalKey: '   ',
      recheckOriginalKey: 'nen-photo-original/p1.jpg',
      originalContentHash: HASH_A,
      recheckOriginalHash: HASH_A,
    },
    {
      etag: 'rev-etag-2',
      recheckKey: 'nen-photo-review/p1-v2.jpg',
      originalKey: 'nen-photo-original/p1.jpg',
      recheckOriginalKey: '',
      originalContentHash: HASH_A,
      recheckOriginalHash: HASH_A,
    },
  ]) {
    const blocked = evaluateInventoryMetadataMatch({
      kind: 'review',
      keyState: 'resolved',
      resolvedKey: 'nen-photo-review/p1-v2.jpg',
      expected: {
        key: 'nen-photo-review/p1-v2.jpg',
        byteSize: 512,
        contentType: 'image/jpeg',
        reviewVersion: 2,
        derivativeSourceVersion: 2,
        trustedOrigin: missingKeys,
      },
      actual: { etag: 'rev-etag-2', size: 512, contentType: 'image/jpeg' },
    });
    assert.equal(blocked.safeToProceed, false);
    assert.equal(blocked.originVerified, false);
    assert.ok(blocked.status === 'unverified_origin' || blocked.status === 'mismatch');
  }

  // 再確認時の原本キーと現在の原本キーが不一致なら、派生キー・ハッシュ・ETag が一致しても mismatch で止める
  const driftedOriginalKey = evaluateInventoryMetadataMatch({
    kind: 'public',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-public/p1-v2.jpg',
    expected: {
      key: 'nen-photo-public/p1-v2.jpg',
      byteSize: 512,
      contentType: 'image/jpeg',
      reviewVersion: 2,
      derivativeSourceVersion: 2,
      trustedOrigin: {
        etag: 'pub-etag-2',
        recheckKey: 'nen-photo-public/p1-v2.jpg',
        originalKey: 'nen-photo-original/p1-current.jpg',
        recheckOriginalKey: 'nen-photo-original/p1-old.jpg',
        originalContentHash: HASH_A,
        recheckOriginalHash: HASH_A,
      },
    },
    actual: { etag: 'pub-etag-2', size: 512, contentType: 'image/jpeg' },
  });
  assert.equal(driftedOriginalKey.status, 'mismatch');
  assert.equal(driftedOriginalKey.safeToProceed, false);
  assert.equal(driftedOriginalKey.originVerified, false);

  // 派生に記録済み ETag が無い場合は unverified_origin で止める
  const unverifiedDerivative = evaluateInventoryMetadataMatch({
    kind: 'review',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-review/p1-v2.jpg',
    expected: {
      key: 'nen-photo-review/p1-v2.jpg',
      byteSize: 512,
      contentType: 'image/jpeg',
      reviewVersion: 2,
      derivativeSourceVersion: 2,
      trustedOrigin: null,
    },
    actual: { etag: 'rev-etag-2', size: 512, contentType: 'image/jpeg' },
  });
  assert.equal(unverifiedDerivative.status, 'unverified_origin');
  assert.equal(unverifiedDerivative.safeToProceed, false);
  assert.equal(unverifiedDerivative.originVerified, false);

  // 裏付け（recheckKey / originalContentHash）が欠けた素の ETag だけでは通さない
  const unbackedEtag = evaluateInventoryMetadataMatch({
    kind: 'review',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-review/p1-v2.jpg',
    expected: {
      key: 'nen-photo-review/p1-v2.jpg',
      byteSize: 512,
      contentType: 'image/jpeg',
      reviewVersion: 2,
      derivativeSourceVersion: 2,
      trustedOrigin: { etag: 'rev-etag-2' },
    },
    actual: { etag: 'rev-etag-2', size: 512, contentType: 'image/jpeg' },
  });
  assert.equal(unbackedEtag.status, 'unverified_origin');
  assert.equal(unbackedEtag.safeToProceed, false);

  const staleDerivative = evaluateInventoryMetadataMatch({
    kind: 'review',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-review/p1-v2.jpg',
    expected: {
      key: 'nen-photo-review/p1-v2.jpg',
      byteSize: 512,
      contentType: 'image/jpeg',
      reviewVersion: 2,
      derivativeSourceVersion: 1,
      trustedOrigin: {
        etag: 'rev-etag-1',
        recheckKey: 'nen-photo-review/p1-v2.jpg',
        originalKey: 'nen-photo-original/p1.jpg',
        recheckOriginalKey: 'nen-photo-original/p1.jpg',
        originalContentHash: HASH_A,
        recheckOriginalHash: HASH_A,
      },
    },
    actual: { etag: 'rev-etag-1', size: 512, contentType: 'image/jpeg' },
  });
  assert.equal(staleDerivative.status, 'mismatch');
  assert.equal(staleDerivative.safeToProceed, false);
});

test('stage 1 fails closed when expected metadata, key, object, or R2 metadata is missing', () => {
  const missingSize = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: { key: 'nen-photo-original/p1.jpg', byteSize: null, contentType: 'image/jpeg' },
    actual: { etag: 'e1', size: 100, contentType: 'image/jpeg' },
  });
  assert.equal(missingSize.status, 'expected_missing');
  assert.equal(missingSize.safeToProceed, false);

  const missingDerivativeRow = evaluateInventoryMetadataMatch({
    kind: 'public',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-public/p1.jpg',
    expected: null,
    actual: { etag: 'e1', size: 100, contentType: 'image/jpeg' },
  });
  assert.equal(missingDerivativeRow.status, 'expected_missing');
  assert.equal(missingDerivativeRow.safeToProceed, false);

  const unresolved = evaluateInventoryMetadataMatch({
    kind: 'review',
    keyState: 'unresolved',
    expected: null,
    actual: null,
  });
  assert.equal(unresolved.status, 'unresolved_key');
  assert.equal(unresolved.safeToProceed, false);

  const absentOriginal = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'absent',
    expected: null,
    actual: null,
  });
  assert.equal(absentOriginal.status, 'expected_missing');
  assert.equal(absentOriginal.safeToProceed, false);

  const absentOptionalDerivative = evaluateInventoryMetadataMatch({
    kind: 'public',
    keyState: 'absent',
    expected: null,
    actual: null,
  });
  assert.equal(absentOptionalDerivative.status, 'not_applicable');
  assert.equal(absentOptionalDerivative.safeToProceed, true);
  assert.equal(absentOptionalDerivative.originVerified, true);

  const missingObject = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: { key: 'nen-photo-original/p1.jpg', byteSize: 100, contentType: 'image/jpeg' },
    actual: null,
  });
  assert.equal(missingObject.status, 'object_missing');
  assert.equal(missingObject.safeToProceed, false);

  const missingR2Etag = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: { key: 'nen-photo-original/p1.jpg', byteSize: 100, contentType: 'image/jpeg' },
    actual: { etag: '', size: 100, contentType: 'image/jpeg' },
  });
  assert.equal(missingR2Etag.status, 'metadata_missing');
  assert.equal(missingR2Etag.safeToProceed, false);

  const missingR2Mime = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: { key: 'nen-photo-original/p1.jpg', byteSize: 100, contentType: 'image/jpeg' },
    actual: { etag: 'e1', size: 100, contentType: null },
  });
  assert.equal(missingR2Mime.status, 'metadata_missing');
  assert.equal(missingR2Mime.safeToProceed, false);
});

test('stage 1 fails closed on key, size, MIME, or recheck hash mismatch', () => {
  const keyMismatch = evaluateInventoryMetadataMatch({
    kind: 'review',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-review/old.jpg',
    expected: {
      key: 'nen-photo-review/new.jpg',
      byteSize: 100,
      contentType: 'image/jpeg',
      reviewVersion: 1,
      derivativeSourceVersion: 1,
    },
    actual: { etag: 'e1', size: 100, contentType: 'image/jpeg' },
  });
  assert.equal(keyMismatch.status, 'mismatch');
  assert.equal(keyMismatch.safeToProceed, false);

  const sizeMismatch = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: { key: 'nen-photo-original/p1.jpg', byteSize: 100, contentType: 'image/jpeg' },
    actual: { etag: 'e1', size: 101, contentType: 'image/jpeg' },
  });
  assert.equal(sizeMismatch.status, 'mismatch');
  assert.equal(sizeMismatch.safeToProceed, false);

  const mimeMismatch = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: { key: 'nen-photo-original/p1.jpg', byteSize: 100, contentType: 'image/jpeg' },
    actual: { etag: 'e1', size: 100, contentType: 'image/png' },
  });
  assert.equal(mimeMismatch.status, 'mismatch');
  assert.equal(mimeMismatch.safeToProceed, false);

  const recheckHashDrift = evaluateInventoryMetadataMatch({
    kind: 'review',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-review/p1-v1.jpg',
    expected: {
      key: 'nen-photo-review/p1-v1.jpg',
      byteSize: 100,
      contentType: 'image/jpeg',
      reviewVersion: 1,
      derivativeSourceVersion: 1,
      trustedOrigin: {
        etag: 'e1',
        recheckKey: 'nen-photo-review/p1-v1.jpg',
        originalKey: 'nen-photo-original/p1.jpg',
        recheckOriginalKey: 'nen-photo-original/p1.jpg',
        originalContentHash: HASH_A,
        recheckOriginalHash: HASH_B,
      },
    },
    actual: { etag: 'e1', size: 100, contentType: 'image/jpeg' },
  });
  assert.equal(recheckHashDrift.status, 'mismatch');
  assert.equal(recheckHashDrift.safeToProceed, false);

  const originalKeyDrift = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: {
      key: 'nen-photo-original/p1.jpg',
      byteSize: 100,
      contentType: 'image/jpeg',
      trustedOrigin: {
        etag: 'e1',
        recheckKey: 'nen-photo-original/p1.jpg',
        originalKey: 'nen-photo-original/other.jpg',
        recheckOriginalKey: 'nen-photo-original/other.jpg',
        originalContentHash: HASH_A,
        recheckOriginalHash: HASH_A,
      },
    },
    actual: { etag: 'e1', size: 100, contentType: 'image/jpeg' },
  });
  assert.equal(originalKeyDrift.status, 'mismatch');
  assert.equal(originalKeyDrift.safeToProceed, false);

  const originalMissingRecheckOriginKeys = evaluateInventoryMetadataMatch({
    kind: 'original',
    keyState: 'resolved',
    resolvedKey: 'nen-photo-original/p1.jpg',
    expected: {
      key: 'nen-photo-original/p1.jpg',
      byteSize: 100,
      contentType: 'image/jpeg',
      trustedOrigin: {
        etag: 'e1',
        recheckKey: 'nen-photo-original/p1.jpg',
        originalContentHash: HASH_A,
        recheckOriginalHash: HASH_A,
      },
    },
    actual: { etag: 'e1', size: 100, contentType: 'image/jpeg' },
  });
  assert.equal(originalMissingRecheckOriginKeys.status, 'unverified_origin');
  assert.equal(originalMissingRecheckOriginKeys.safeToProceed, false);
});

test('stage 2 permits action only when originVerified is true and expected ETag/size/sha256 match current R2 head', () => {
  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: { etag: '"abc123"', size: 4096, originVerified: true },
      actual: { etag: 'abc123', size: 4096 },
    }),
    { status: 'version_matched', safeToProceed: true },
  );

  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: { etag: 'abc123', size: 4096, originVerified: true, sha256: HASH_A },
      actual: { etag: 'abc123', size: 4096, sha256: HASH_A },
    }),
    { status: 'version_matched', safeToProceed: true },
  );

  // originVerified が true でない期待版は、ETag・size が一致しても必ず止める
  for (const unverified of [
    { etag: 'abc123', size: 4096 },
    { etag: 'abc123', size: 4096, originVerified: false },
  ]) {
    assert.deepEqual(
      evaluateActionVersionMatch({
        expected: unverified,
        actual: { etag: 'abc123', size: 4096 },
      }),
      { status: 'origin_unverified', safeToProceed: false },
    );
  }

  // 期待版欠落・不正はすべて安全側で中止
  for (const badExpected of [
    null,
    undefined,
    { etag: '', size: 4096, originVerified: true },
    { etag: 'abc123', size: -1, originVerified: true },
    { etag: 'abc123', size: 1.5, originVerified: true },
    { etag: 'abc123', size: 4096, originVerified: true, sha256: 'not-a-sha256' },
  ]) {
    assert.deepEqual(
      evaluateActionVersionMatch({
        expected: badExpected,
        actual: { etag: 'abc123', size: 4096, sha256: HASH_A },
      }),
      { status: 'expected_version_missing', safeToProceed: false },
    );
  }

  // 処置直前の R2 不在・メタデータ欠落は安全側で中止
  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: { etag: 'abc123', size: 4096, originVerified: true },
      actual: null,
    }),
    { status: 'actual_object_missing', safeToProceed: false },
  );
  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: { etag: 'abc123', size: 4096, originVerified: true },
      actual: { etag: '', size: 4096 },
    }),
    { status: 'actual_metadata_missing', safeToProceed: false },
  );
  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: { etag: 'abc123', size: 4096, originVerified: true, sha256: HASH_A },
      actual: { etag: 'abc123', size: 4096 },
    }),
    { status: 'actual_metadata_missing', safeToProceed: false },
  );

  // 棚卸し後の差し替え（ETag / size / sha256 不一致）は安全側で中止
  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: { etag: 'abc123', size: 4096, originVerified: true },
      actual: { etag: 'xyz999', size: 4096 },
    }),
    { status: 'version_mismatch', safeToProceed: false },
  );
  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: { etag: 'abc123', size: 4096, originVerified: true },
      actual: { etag: 'abc123', size: 4097 },
    }),
    { status: 'version_mismatch', safeToProceed: false },
  );
  assert.deepEqual(
    evaluateActionVersionMatch({
      expected: { etag: 'abc123', size: 4096, originVerified: true, sha256: HASH_A },
      actual: { etag: 'abc123', size: 4096, sha256: HASH_B },
    }),
    { status: 'version_mismatch', safeToProceed: false },
  );
});
