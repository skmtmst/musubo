import { describe, expect, test } from 'vitest';
import { verifyImageIntegrity } from './image-check.js';
import {
  makeCorruptedGifLzw,
  makeCorruptedImage,
  makeCorruptedJpeg,
  makeHeaderOnlyGif,
  makeHeaderOnlyHeic,
  makeHeaderOnlyWebp,
  makeSyntheticGif,
  makeSyntheticJpeg,
  makeSyntheticMultiPixelGif,
  makeSyntheticPng,
  makeSyntheticWebp,
  makeVp8xOnlyWebp,
} from './test-fixtures.js';

describe('画像本体の末尾までの構造検査', () => {
  test('完全な合成 PNG・JPEG・GIF・WebP を正常として通す', () => {
    expect(verifyImageIntegrity(makeSyntheticPng(), 'image/png')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticJpeg(), 'image/jpeg')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticGif(), 'image/gif')).toEqual({ ok: true });
    expect(verifyImageIntegrity(makeSyntheticMultiPixelGif(), 'image/gif')).toEqual({ ok: true });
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

  test('LZW 本体が破損した GIF（未定義コード・画素不足・EOI欠落・末尾ゴミ）を拒否する', () => {
    // 外枠と終端は揃っているが LZW が不正コードの GIF
    expect(verifyImageIntegrity(makeCorruptedGifLzw(), 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // 2x2 を宣言しながら 1 画素分で EOI に到達する画素不足 GIF
    const shortPixelGif = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
      0x02, 0x00, 0x02, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00,
      0x02,
      0x02, 0x44, 0x01, // 1x1 用の LZW（Clear, 0, EOI）
      0x00,
      0x3b,
    ]);
    expect(verifyImageIntegrity(shortPixelGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // 2x2 なのに 1 画素分だけでビット列が途切れている途中欠損 GIF
    const truncatedStreamGif = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
      0x02, 0x00, 0x02, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00,
      0x02,
      0x01, 0x04, // Clear(4), 0 のみで残り 3 画素欠落
      0x00,
      0x3b,
    ]);
    expect(verifyImageIntegrity(truncatedStreamGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // 1x1 なのに 2 画素以上を出力する画素超過 GIF
    const overflowPixelGif = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
      0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
      0x02,
      0x02, 0x44, 0x5c, // 4 画素分の LZW
      0x00,
      0x3b,
    ]);
    expect(verifyImageIntegrity(overflowPixelGif, 'image/gif')).toEqual({
      ok: false,
      reason: 'corrupted_image',
    });

    // EOI 完了後に非 0 のゴミバイトがサブブロック内に続く GIF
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
});
