import { describe, expect, test } from 'vitest';
import { verifyImageIntegrity, verifyImageIntegrityAsync } from './image-check.js';
import {
  getLossyVp8DctByteLength,
  makeCorruptedGifLzw,
  makeCorruptedImage,
  makeCorruptedJpeg,
  makeCorruptedVp8HeaderWebp,
  makeCorruptedVp8lWebp,
  makeDuplicateSimpleSymbolVp8lWebp,
  makeExcessiveHuffmanGroupsVp8lWebp,
  makeExcessiveTreeNodesVp8lWebp,
  makeHeaderOnlyGif,
  makeHeaderOnlyHeic,
  makeHeaderOnlyWebp,
  makeMultiFramePixelBombWebp,
  makeOversizedDimensionVp8lWebp,
  makeReversedMetaSymbolsVp8lWebp,
  makeSyntheticCwebpLossy64x48Webp,
  makeSyntheticGif,
  makeSyntheticJpeg,
  makeSyntheticLossy16x16Webp,
  makeSyntheticLossyCompressedAlphWebp,
  makeSyntheticLossyRawAlphWebp,
  makeSyntheticLossyVp8Webp,
  makeSyntheticMultiPixelGif,
  makeSyntheticMultiPixelWebp,
  makeSyntheticPng,
  makeSyntheticWebp,
  makeTruncatedDctLossyVp8Webp,
  makeVp8xOnlyWebp,
} from './test-fixtures.js';

describe('画像本体の構造検査と資源上限', () => {
  test('完全な合成 PNG・JPEG・GIF・可逆 WebP・非可逆 WebP（ALPH 透過付き含む）を正常として通す', () => {
    expect(verifyImageIntegrity(makeSyntheticPng(), 'image/png')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticJpeg(), 'image/jpeg')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticGif(), 'image/gif')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticMultiPixelGif(), 'image/gif')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticWebp(), 'image/webp')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticMultiPixelWebp(), 'image/webp')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeDuplicateSimpleSymbolVp8lWebp(), 'image/webp')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeReversedMetaSymbolsVp8lWebp(), 'image/webp')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticLossyVp8Webp(), 'image/webp')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticLossy16x16Webp(), 'image/webp')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticCwebpLossy64x48Webp(), 'image/webp')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticLossyRawAlphWebp(), 'image/webp')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticLossyCompressedAlphWebp(), 'image/webp')).toEqual({ ok: true });
  });

  test('本体が無いヘッダーだけの GIF・WebP・VP8X のみを破損として拒否する', () => {
    expect(verifyImageIntegrity(makeHeaderOnlyGif(), 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });
    expect(verifyImageIntegrity(makeHeaderOnlyWebp(), 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });
    expect(verifyImageIntegrity(makeVp8xOnlyWebp(), 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });
  });

  test('構造検証に対応しない HEIC・HEIF は非対応形式として拒否する', () => {
    expect(verifyImageIntegrity(makeHeaderOnlyHeic(), 'image/heic')).toEqual({
      ok: false,
      reason: 'unsupported_image_format',
    });
    expect(verifyImageIntegrity(makeHeaderOnlyHeic(), 'image/heif')).toEqual({
      ok: false,
      reason: 'unsupported_image_format',
    });
  });

  test('途中欠損や CRC 破損の PNG・JPEG・GIF・WebP を拒否する', () => {
    expect(verifyImageIntegrity(makeCorruptedImage(), 'image/png')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });
    expect(verifyImageIntegrity(makeCorruptedJpeg(), 'image/jpeg')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const badCrcPng = Uint8Array.from(makeSyntheticPng());
    const idx = badCrcPng.byteLength - 18;
    badCrcPng[idx] = (badCrcPng[idx] ?? 0) ^ 0xff;
    expect(verifyImageIntegrity(badCrcPng, 'image/png')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const trailingGif = Buffer.concat([Buffer.from(makeSyntheticGif()), Buffer.from([0x00])]);
    expect(verifyImageIntegrity(trailingGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const truncatedWebp = makeSyntheticWebp().subarray(0, 18);
    expect(verifyImageIntegrity(truncatedWebp, 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });
  });

  test('LZW 本体が破損した GIF（未定義コード・画素不足・EOI欠落・末尾ゴミ）を拒否する', () => {
    expect(verifyImageIntegrity(makeCorruptedGifLzw(), 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const shortPixelGif = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
      0x02, 0x00, 0x02, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00,
      0x02,
      0x02, 0x44, 0x01,
      0x00,
      0x3b,
    ]);
    expect(verifyImageIntegrity(shortPixelGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const truncatedStreamGif = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
      0x02, 0x00, 0x02, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00,
      0x02,
      0x01, 0x04,
      0x00,
      0x3b,
    ]);
    expect(verifyImageIntegrity(truncatedStreamGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const overflowPixelGif = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
      0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
      0x02,
      0x02, 0x44, 0x5c,
      0x00,
      0x3b,
    ]);
    expect(verifyImageIntegrity(overflowPixelGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const trailingGarbageLzwGif = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
      0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
      0x02,
      0x03, 0x44, 0x01, 0xaa,
      0x00,
      0x3b,
    ]);
    expect(verifyImageIntegrity(trailingGarbageLzwGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });
  });

  test('壊れた VP8L・壊れた非可逆 VP8（DCT 欠落・VP8X 寸法不一致・壊れた ALPH）を破損（corrupted_image）として拒否する', () => {
    expect(verifyImageIntegrity(makeCorruptedVp8lWebp(), 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const validWebp = makeSyntheticWebp();
    const vp8lPayload = validWebp.subarray(20, 20 + 17);
    const bloatedPayload = Buffer.concat([Buffer.from(vp8lPayload), Buffer.from([0xaa, 0xbb, 0xcc])]);
    const bloatedWebp = Buffer.alloc(20 + bloatedPayload.byteLength);
    bloatedWebp.write('RIFF', 0, 'ascii');
    bloatedWebp.writeUInt32LE(12 + bloatedPayload.byteLength, 4);
    bloatedWebp.write('WEBP', 8, 'ascii');
    bloatedWebp.write('VP8L', 12, 'ascii');
    bloatedWebp.writeUInt32LE(bloatedPayload.byteLength, 16);
    bloatedPayload.copy(bloatedWebp, 20);
    expect(verifyImageIntegrity(bloatedWebp, 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    const multiVp8l = makeSyntheticMultiPixelWebp().subarray(20, 20 + 24);
    const cutWebp = Buffer.alloc(20 + multiVp8l.byteLength);
    cutWebp.write('RIFF', 0, 'ascii');
    cutWebp.writeUInt32LE(12 + multiVp8l.byteLength, 4);
    cutWebp.write('WEBP', 8, 'ascii');
    cutWebp.write('VP8L', 12, 'ascii');
    cutWebp.writeUInt32LE(multiVp8l.byteLength, 16);
    Buffer.from(multiVp8l).copy(cutWebp, 20);
    expect(verifyImageIntegrity(cutWebp, 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    expect(verifyImageIntegrity(makeCorruptedVp8HeaderWebp(), 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // Partition 0 のみで後続の DCT トークンパーティションが 0 バイトの非可逆 VP8
    const lossy = Buffer.from(makeSyntheticLossyVp8Webp());
    const part0Len = (lossy.readUIntLE(20, 3) >>> 5);
    const noDctPayload = lossy.subarray(20, 20 + 10 + part0Len);
    const pad = noDctPayload.byteLength % 2;
    const noDctWebp = Buffer.alloc(20 + noDctPayload.byteLength + pad, 0);
    noDctWebp.write('RIFF', 0, 'ascii');
    noDctWebp.writeUInt32LE(12 + noDctPayload.byteLength + pad, 4);
    noDctWebp.write('WEBP', 8, 'ascii');
    noDctWebp.write('VP8 ', 12, 'ascii');
    noDctWebp.writeUInt32LE(noDctPayload.byteLength, 16);
    noDctPayload.copy(noDctWebp, 20);
    expect(verifyImageIntegrity(noDctWebp, 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // VP8X のキャンバス寸法（2x2 → 3x2 に改変）と後続 VP8 の寸法（2x2）が食い違う WebP
    const badCanvas = Buffer.from(makeSyntheticLossyRawAlphWebp());
    badCanvas[24] = 0x02; // canvasW = 3 (VP8 は width = 2)
    expect(verifyImageIntegrity(badCanvas, 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // 非圧縮 ALPH（C=0）の画素バイト数が不足している WebP
    const badRawAlph = Buffer.from(makeSyntheticLossyRawAlphWebp());
    badRawAlph[30 + 8] = 0xc0; // ALPH 予約ビット異常
    expect(verifyImageIntegrity(badRawAlph, 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // RIFF 長・VP8 チャンク長は整合したまま DCT 圧縮本体を 1 バイト・半分・末尾直前で途中切断した非可逆 WebP
    const cwebpLossy = makeSyntheticCwebpLossy64x48Webp();
    const dctLen = getLossyVp8DctByteLength(cwebpLossy);
    for (const truncatedLossy of [
      makeTruncatedDctLossyVp8Webp(cwebpLossy, 1),
      makeTruncatedDctLossyVp8Webp(cwebpLossy, Math.floor(dctLen / 2)),
      makeTruncatedDctLossyVp8Webp(cwebpLossy, dctLen - 8),
      makeTruncatedDctLossyVp8Webp(makeSyntheticLossy16x16Webp(), 1),
      makeTruncatedDctLossyVp8Webp(makeSyntheticLossyCompressedAlphWebp(), 1),
    ]) {
      expect(verifyImageIntegrity(truncatedLossy, 'image/webp')).toEqual({
        ok: false,
        reason: 'corrupted_image',
      });
    }
  });

  test('過大寸法・累積画素爆発アニメ・過剰ハフマン群／ノード数の細工 WebP を確保前に短時間で拒否する', () => {
    const started = performance.now();
    const samples = [
      makeOversizedDimensionVp8lWebp(),
      makeMultiFramePixelBombWebp(4096, 4096, 16),
      makeMultiFramePixelBombWebp(1, 1, 65),
      makeExcessiveHuffmanGroupsVp8lWebp(1024),
      makeExcessiveTreeNodesVp8lWebp(160),
    ];
    for (const sample of samples) {
      expect(verifyImageIntegrity(sample, 'image/webp')).toEqual({
        ok: false,
        reason: 'image_limits_exceeded',
      });
    }
    expect(performance.now() - started).toBeLessThan(200);
  });

  test('隔離 Worker の強制中断期限を超えた場合は停滞ワーカーを即時終了して拒否し、後続要求は正常処理できる', async () => {
    const started = performance.now();
    const timedOut = await verifyImageIntegrityAsync(makeSyntheticPng(), 'image/png', {
      timeoutMs: 40,
      _simulateWorkerBlockMs: 5_000,
    });
    const elapsed = performance.now() - started;
    expect(timedOut).toEqual({ ok: false, reason: 'image_limits_exceeded' });
    expect(elapsed).toBeLessThan(1_000);

    const nextRes = await verifyImageIntegrityAsync(makeSyntheticLossy16x16Webp(), 'image/webp');
    expect(nextRes).toEqual({ ok: true });
  });
});
