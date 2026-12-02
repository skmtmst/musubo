import { describe, expect, test } from 'vitest';
import { verifyImageIntegrity } from './image-check.js';
import {
  makeCorruptedImage,
  makeCorruptedJpeg,
  makeHeaderOnlyGif,
  makeHeaderOnlyHeic,
  makeHeaderOnlyWebp,
  makeSyntheticGif,
  makeSyntheticJpeg,
  makeSyntheticPng,
  makeSyntheticWebp,
  makeVp8xOnlyWebp,
} from './test-fixtures.js';

describe('画像本体の末尾までの構造検査', () => {
  test('完全な合成 PNG・JPEG・GIF・WebP を正常として通す', () => {
    expect(verifyImageIntegrity(makeSyntheticPng(), 'image/png')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticJpeg(), 'image/jpeg')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticGif(), 'image/gif')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticWebp(), 'image/webp')).toEqual({ ok: true });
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

  test('完全検証できない HEIC・HEIF はヘッダーだけでも非対応形式として拒否する', () => {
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

    // PNG の本体バイトを 1 バイト改ざんすると CRC 不一致で落ちる
    const badCrcPng = Uint8Array.from(makeSyntheticPng());
    const idx = badCrcPng.byteLength - 18;
    badCrcPng[idx] = (badCrcPng[idx] ?? 0) ^ 0xff;
    expect(verifyImageIntegrity(badCrcPng, 'image/png')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // 末尾に余計なバイトが付いた GIF を拒否する
    const trailingGif = Buffer.concat([Buffer.from(makeSyntheticGif()), Buffer.from([0x00])]);
    expect(verifyImageIntegrity(trailingGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // 途中欠損した WebP を拒否する
    const truncatedWebp = makeSyntheticWebp().subarray(0, 18);
    expect(verifyImageIntegrity(truncatedWebp, 'image/webp')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });
  });
});
