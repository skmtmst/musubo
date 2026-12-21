import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CVD_HEADER_BYTES } from './definitions.js';

/** 試験内で生成する 1x1 の最小合成 PNG。実写真は使わない。 */
export function makeSyntheticPng(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
}

/** 試験内で生成する 1x1 の有効な最小合成 JPEG（DQT・SOF0・DHT・SOS・符号化データ・EOI）。 */
export function makeSyntheticJpeg(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
      'base64',
    ),
  );
}

/** 試験内で生成する 1x1 の有効な最小合成 GIF（LSD・GCT・Image Descriptor・LZW 本体・終端）。 */
export function makeSyntheticGif(): Uint8Array {
  return Uint8Array.from(
    Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  );
}

/** 試験内で生成する 2x2 の有効な合成 GIF（辞書参照と 3→4bit 拡張を含む正規 LZW 本体）。 */
export function makeSyntheticMultiPixelGif(): Uint8Array {
  return Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    0x02, 0x00, 0x02, 0x00, 0x80, 0x00, 0x00, // 2x2 LSD + 2色 GCT
    0x00, 0x00, 0x00, 0xff, 0xff, 0xff, // GCT
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00, // 2x2 Image Descriptor
    0x02, // LZW minCodeSize = 2
    0x02, 0x44, 0x5c, // Clear(4), 0, 1, Dict(6=[0,1]), EOI(5 in 4bit)
    0x00, // Sub-block terminator
    0x3b, // Trailer
  ]);
}

/** 外枠・サブブロック終端・GIF終端は揃っているが LZW 圧縮本体が破損している合成 GIF。 */
export function makeCorruptedGifLzw(): Uint8Array {
  return Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, // 1x1 LSD + 2色 GCT
    0x00, 0x00, 0x00, 0xff, 0xff, 0xff, // GCT
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // 1x1 Image Descriptor
    0x02, // LZW minCodeSize = 2
    0x02, 0xff, 0xff, // 未定義 LZW コード列（復号不能）
    0x00, // Sub-block terminator
    0x3b, // Trailer
  ]);
}

/** 試験内で生成する 1x1 の有効な最小合成 WebP（RIFF・WEBP・VP8L ロスレス本体）。 */
export function makeSyntheticWebp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64'),
  );
}

/** 試験内で生成する 4x3 の複数画素・変換付き有効合成 WebP（VP8L ロスレス本体）。 */
export function makeSyntheticMultiPixelWebp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      '524946463c000000574542505650384c300000002f038000005f3050028164b0f007130824e3e44f33cefc870a00c3f3bc01002008205188258759569a65d288fe07363b',
      'hex',
    ),
  );
}

/** VP8L ヘッダーに 1 バイトの 0 を足しただけの復号不能な 26 バイト合成 WebP。 */
export function makeCorruptedVp8lWebp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from('5249464612000000574542505650384c060000002f0000000000', 'hex'),
  );
}

/** 非可逆 VP8 チャンクを持つ 4x3 の合成 WebP（算術符号化 DCT 非対応の確認用）。 */
export function makeSyntheticLossyVp8Webp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      '5249464650000000574542505650382044000000b001009d012a0400030002003425900274010ef69e4000fede35db7c23edaf2c05e53aea514c899fa06775e2bfe203e7ffcaed4fadee3fe0e4c547d3e8fdf3ffe4bb8000',
      'hex',
    ),
  );
}

/** VP8 キーフレーム先頭印（0x9d 0x01 0x2a）が壊れている合成 WebP。 */
export function makeCorruptedVp8HeaderWebp(): Uint8Array {
  return Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x16, 0x00, 0x00, 0x00, // size = 22
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x20, // VP8
    0x0a, 0x00, 0x00, 0x00, // chunk size = 10
    0x20, 0x00, 0x00, // keyframe, firstPartitionLen = 1 (overflows 10-byte chunk)
    0x00, 0x00, 0x00, // invalid sync code
    0x01, 0x00, 0x01, 0x00,
  ]);
}

/** ヘッダーだけで画像本体が無い合成 GIF。 */
export function makeHeaderOnlyGif(): Uint8Array {
  return Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, // 1x1 LSD (no GCT)
    0x3b, // trailer without any image descriptor
  ]);
}

/** ヘッダーだけで画像本体が無い合成 WebP（RIFF + WEBP のみ）。 */
export function makeHeaderOnlyWebp(): Uint8Array {
  return Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x0c, 0x00, 0x00, 0x00, // size = 12 (total 20 bytes)
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x4a, 0x55, 0x4e, 0x4b, // JUNK chunk (no VP8/VP8L bitstream)
    0x00, 0x00, 0x00, 0x00,
  ]);
}

/** VP8X ヘッダーだけで画像フレームが無い合成 WebP。 */
export function makeVp8xOnlyWebp(): Uint8Array {
  return Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x16, 0x00, 0x00, 0x00, // size = 22 (total 30 bytes)
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x58, // VP8X
    0x0a, 0x00, 0x00, 0x00, // chunk size = 10
    0x00, 0x00, 0x00, 0x00, // flags
    0x00, 0x00, 0x00, // canvas width - 1 = 0 (1px)
    0x00, 0x00, 0x00, // canvas height - 1 = 0 (1px)
  ]);
}

/** ヘッダーだけで画像本体が無い合成 HEIC（ftypheic のみ）。 */
export function makeHeaderOnlyHeic(): Uint8Array {
  return Uint8Array.from([
    0x00, 0x00, 0x00, 0x10, // box size = 16
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x68, 0x65, 0x69, 0x63, // heic
    0x00, 0x00, 0x00, 0x00,
  ]);
}

/** 壊れた画像バイト列（PNG の先頭印だけで途中欠損）。 */
export function makeCorruptedImage(): Uint8Array {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef]);
}

/** 末尾が欠損した壊れた JPEG バイト列。 */
export function makeCorruptedJpeg(): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
}

/** 無害な EICAR 標準ウイルス検知試験文字列を実行時に組み立てる。 */
export function makeEicarBytes(): Uint8Array {
  const partA = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$';
  const partB = 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
  return Uint8Array.from(Buffer.from(`${partA}${partB}`, 'ascii'));
}

/** 合成 CVD ヘッダー（512 バイト）とダミー本体を生成する。 */
export function makeSyntheticCvd(options: {
  version: number;
  issuedAtSeconds: number;
  signatures?: number;
}): Buffer {
  const headerText = [
    'ClamAV-VDB',
    '02 Dec 2026 00-00 +0000',
    String(options.version),
    String(options.signatures ?? 1000),
    '90',
    '0123456789abcdef0123456789abcdef',
    'synthetic-dsig',
    'builder',
    String(options.issuedAtSeconds),
  ].join(':');
  const header = Buffer.alloc(CVD_HEADER_BYTES, 0x20);
  header.write(headerText, 0, 'ascii');
  return Buffer.concat([header, Buffer.from(`synthetic-cvd-body-${options.version}`, 'ascii')]);
}

export async function writeSyntheticDbDir(
  dir: string,
  options: {
    mainIssuedAtSeconds: number;
    dailyIssuedAtSeconds: number;
    bytecodeIssuedAtSeconds?: number;
    mainVersion?: number;
    dailyVersion?: number;
    bytecodeVersion?: number;
  },
): Promise<void> {
  await writeFile(
    join(dir, 'main.cvd'),
    makeSyntheticCvd({ version: options.mainVersion ?? 62, issuedAtSeconds: options.mainIssuedAtSeconds }),
  );
  await writeFile(
    join(dir, 'daily.cvd'),
    makeSyntheticCvd({ version: options.dailyVersion ?? 27500, issuedAtSeconds: options.dailyIssuedAtSeconds }),
  );
  await writeFile(
    join(dir, 'bytecode.cvd'),
    makeSyntheticCvd({
      version: options.bytecodeVersion ?? 339,
      issuedAtSeconds: options.bytecodeIssuedAtSeconds ?? options.mainIssuedAtSeconds,
    }),
  );
}
