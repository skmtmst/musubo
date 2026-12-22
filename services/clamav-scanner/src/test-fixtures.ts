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

/** 簡易ハフマン符号の2記号が同一（0, 0）である RFC 9649 準拠の有効な 30 バイト合成 VP8L WebP。 */
export function makeDuplicateSimpleSymbolVp8lWebp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from('5249464616000000574542505650384c090000002f000000001880880800', 'hex'),
  );
}

/** メタ画像の簡易ハフマン2記号が (1, 0) 順で記録され正準順配置を要する有効な 32 バイト合成 VP8L WebP。 */
export function makeReversedMetaSymbolsVp8lWebp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from('5249464618000000574542505650384c0c0000002f0000000084058888101111', 'hex'),
  );
}

/** 非可逆 VP8 チャンクを持つ 4x3 の有効な合成 WebP。 */
export function makeSyntheticLossyVp8Webp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      '5249464650000000574542505650382044000000b001009d012a0400030002003425900274010ef69e4000fede35db7c23edaf2c05e53aea514c899fa06775e2bfe203e7ffcaed4fadee3fe0e4c547d3e8fdf3ffe4bb8000',
      'hex',
    ),
  );
}

/** 16x16 グラデーションの有効な非可逆 VP8 合成 WebP。 */
export function makeSyntheticLossy16x16Webp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      '524946465a00000057454250565038204e0000007002009d012a1000100001402625b00274ba01f801f8800331c3e10000fefea9e5245f37f56d8ff7a50cd67e05c4ee4e7fe92abab17bc32f97effc7dd1d71da95c76ebc09fdf829b35e3a3000000',
      'hex',
    ),
  );
}

/** VP8X + 非圧縮 ALPH（C=0）+ VP8 チャンクを持つ 2x2 の有効な透過付き非可逆合成 WebP。 */
export function makeSyntheticLossyRawAlphWebp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      '524946465200000057454250565038580a00000010000000010000010000414c5048050000000000251338005650382026000000d001009d012a02000200014026259c02b0010efe03c80000fefe9084dc4bf2402aace4000000',
      'hex',
    ),
  );
}

/** VP8X + 可逆圧縮 ALPH（C=1）+ VP8 チャンクを持つ 8x8 の有効な透過付き非可逆合成 WebP。 */
export function makeSyntheticLossyCompressedAlphWebp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      '52494646a000000057454250565038580a00000010000000070000070000414c5048160000000517201048610c1f11e1201020fe4f306a21a2ff410e5650382064000000d001009d012a0800080001402625b0027400f4b25620b800fefc03f202d1a958e08011bf72c229a7f45f50ce043ae577ae37eebff3f7ebf6300ffa878f1fbc3fd38b5fe86f7fede9fab9fd0dffc267fff2e7963fe3ff68df9f2ffccbff62d9ec80000000',
      'hex',
    ),
  );
}

/** cwebp -q 80 で符号化した 64x48（12 マクロブロック）の有効な合成幾何模様の非可逆 WebP。 */
export function makeSyntheticCwebpLossy64x48Webp(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      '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',
      'base64',
    ),
  );
}

/** 非可逆 WebP 内の VP8 チャンクに含まれる DCT トークン領域の総バイト数を返す。 */
export function getLossyVp8DctByteLength(sourceWebp: Uint8Array = makeSyntheticCwebpLossy64x48Webp()): number {
  const raw = Buffer.from(sourceWebp);
  let pos = 12;
  while (pos + 8 <= raw.byteLength) {
    const fourcc = raw.toString('ascii', pos, pos + 4);
    const sz = raw.readUInt32LE(pos + 4);
    if (fourcc === 'VP8 ') {
      const vp8 = raw.subarray(pos + 8, pos + 8 + sz);
      const part0Len = vp8.readUIntLE(0, 3) >>> 5;
      return vp8.byteLength - (10 + part0Len);
    }
    pos += 8 + sz + (sz % 2);
  }
  throw new Error('VP8 chunk not found');
}

/**
 * 非可逆 WebP の Partition 0 を保持したまま、DCT 圧縮本体を keepDctBytes バイトだけ残して途中切断し、
 * RIFF 長・VP8 チャンク長・偶数パディングを外枠と一致させた破損 WebP を生成する。
 */
export function makeTruncatedDctLossyVp8Webp(
  sourceWebp: Uint8Array = makeSyntheticCwebpLossy64x48Webp(),
  keepDctBytes = 1,
): Uint8Array {
  const raw = Buffer.from(sourceWebp);
  const chunks: Buffer[] = [Buffer.from('WEBP', 'ascii')];
  let pos = 12;
  let replaced = false;
  while (pos + 8 <= raw.byteLength) {
    const fourcc = raw.toString('ascii', pos, pos + 4);
    const sz = raw.readUInt32LE(pos + 4);
    const payload = raw.subarray(pos + 8, pos + 8 + sz);
    if (fourcc === 'VP8 ' && !replaced) {
      const part0Len = payload.readUIntLE(0, 3) >>> 5;
      const cutPayload = payload.subarray(0, 10 + part0Len + keepDctBytes);
      chunks.push(wrapRiffChunk('VP8 ', cutPayload));
      replaced = true;
    } else {
      chunks.push(wrapRiffChunk(fourcc, payload));
    }
    pos += 8 + sz + (sz % 2);
  }
  if (!replaced) {
    throw new Error('VP8 chunk not found');
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.byteLength, 4);
  return Uint8Array.from(Buffer.concat([header, body]));
}

class SyntheticBitWriter {
  private readonly bits: number[] = [];

  put(value: number, count: number): void {
    for (let i = 0; i < count; i += 1) {
      this.bits.push((value >>> i) & 1);
    }
  }

  toBytes(): Buffer {
    const out = Buffer.alloc(Math.ceil(this.bits.length / 8), 0);
    for (let i = 0; i < this.bits.length; i += 1) {
      if (this.bits[i]) {
        const idx = i >>> 3;
        out[idx] = (out[idx] ?? 0) | (1 << (i & 7));
      }
    }
    return out;
  }
}

function writeSimpleVp8lCode(bw: SyntheticBitWriter, symbol: number): void {
  bw.put(1, 1);
  bw.put(0, 1);
  bw.put(symbol > 1 ? 1 : 0, 1);
  bw.put(symbol, symbol > 1 ? 8 : 1);
}

function wrapRiffChunk(fourcc: string, payload: Buffer): Buffer {
  const pad = payload.byteLength % 2;
  const buf = Buffer.alloc(8 + payload.byteLength + pad, 0);
  buf.write(fourcc, 0, 'ascii');
  buf.writeUInt32LE(payload.byteLength, 4);
  payload.copy(buf, 8);
  return buf;
}

function buildSolidVp8lChunk(width: number, height: number): Buffer {
  const bw = new SyntheticBitWriter();
  bw.put(0, 1); // no transform
  bw.put(0, 1); // no color cache
  bw.put(0, 1); // no meta prefix
  for (const sym of [0, 0, 0, 255, 0]) {
    writeSimpleVp8lCode(bw, sym);
  }
  const hdr = Buffer.alloc(5);
  hdr[0] = 0x2f;
  hdr.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 1);
  return wrapRiffChunk('VP8L', Buffer.concat([hdr, bw.toBytes()]));
}

/** 単一フレームの画素上限（2,500万画素）を超える 8192x8192（約6,710万画素）の 30 バイト合成 VP8L WebP。 */
export function makeOversizedDimensionVp8lWebp(): Uint8Array {
  const vp8l = buildSolidVp8lChunk(8192, 8192);
  const riff = Buffer.alloc(12 + vp8l.byteLength);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + vp8l.byteLength, 4);
  riff.write('WEBP', 8, 'ascii');
  vp8l.copy(riff, 12);
  return Uint8Array.from(riff);
}

/** 各フレームは単一上限内（4096x4096）だが 16 フレーム合計で約 2.68 億画素に達する合成アニメーション WebP。 */
export function makeMultiFramePixelBombWebp(width = 4096, height = 4096, frames = 16): Uint8Array {
  const vp8l = buildSolidVp8lChunk(width, height);
  const vp8xPayload = Buffer.alloc(10, 0);
  vp8xPayload[0] = 0x02; // animation flag
  vp8xPayload.writeUIntLE(width - 1, 4, 3);
  vp8xPayload.writeUIntLE(height - 1, 7, 3);
  const vp8x = wrapRiffChunk('VP8X', vp8xPayload);
  const anim = wrapRiffChunk('ANIM', Buffer.alloc(6, 0));

  const anmfHeader = Buffer.alloc(16, 0);
  anmfHeader.writeUIntLE(width - 1, 6, 3);
  anmfHeader.writeUIntLE(height - 1, 9, 3);
  anmfHeader[12] = 1;
  const anmf = wrapRiffChunk('ANMF', Buffer.concat([anmfHeader, vp8l]));

  const parts: Buffer[] = [Buffer.from('WEBP', 'ascii'), vp8x, anim];
  for (let i = 0; i < frames; i += 1) {
    parts.push(anmf);
  }
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.byteLength, 4);
  return Uint8Array.from(Buffer.concat([header, body]));
}

/** 1x1 画素ながらメタ画像で過剰なハフマン符号表群数（既定 1,024 群）を要求する細工合成 VP8L WebP。 */
export function makeExcessiveHuffmanGroupsVp8lWebp(groupCount = 1024): Uint8Array {
  const bw = new SyntheticBitWriter();
  bw.put(0, 1); // no transform
  bw.put(0, 1); // no color cache
  bw.put(1, 1); // use meta prefix
  bw.put(0, 3); // prefixBits = 2
  bw.put(0, 1); // meta: no color cache
  const maxGroup = groupCount - 1;
  for (const sym of [maxGroup & 0xff, (maxGroup >>> 8) & 0xff, 0, 0, 0]) {
    writeSimpleVp8lCode(bw, sym);
  }
  for (let g = 0; g < groupCount; g += 1) {
    for (let t = 0; t < 5; t += 1) {
      writeSimpleVp8lCode(bw, 0);
    }
  }
  const hdr = Buffer.alloc(5);
  hdr[0] = 0x2f;
  hdr.writeUInt32LE(0, 1); // 1x1
  const vp8l = wrapRiffChunk('VP8L', Buffer.concat([hdr, bw.toBytes()]));
  const riff = Buffer.alloc(12 + vp8l.byteLength);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + vp8l.byteLength, 4);
  riff.write('WEBP', 8, 'ascii');
  vp8l.copy(riff, 12);
  return Uint8Array.from(riff);
}

/** 群数は上限内（160 群）だが全木合計ノード数が上限（131,072 ノード）を超える細工合成 VP8L WebP。 */
export function makeExcessiveTreeNodesVp8lWebp(groupCount = 160): Uint8Array {
  const order = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const writeFullTree = (bw: SyntheticBitWriter, size: number) => {
    const symbols = size >= 256 ? 256 : 32;
    const len = symbols === 256 ? 8 : 5;
    const n = Math.max(4, order.indexOf(len) + 1);
    bw.put(0, 1); // normal code
    bw.put(n - 4, 4);
    for (let i = 0; i < n; i += 1) {
      bw.put(order[i] === len ? 1 : 0, 3);
    }
    bw.put(1, 1); // max_symbol present
    bw.put(symbols === 256 ? 3 : 2, 3);
    bw.put(symbols - 2, symbols === 256 ? 8 : 6);
  };

  const bw = new SyntheticBitWriter();
  bw.put(0, 1); // no transform
  bw.put(0, 1); // no color cache
  bw.put(1, 1); // use meta prefix
  bw.put(0, 3); // prefixBits = 2
  bw.put(0, 1); // meta: no color cache
  const maxGroup = groupCount - 1;
  for (const sym of [maxGroup & 0xff, (maxGroup >>> 8) & 0xff, 0, 0, 0]) {
    writeSimpleVp8lCode(bw, sym);
  }
  for (let g = 0; g < groupCount; g += 1) {
    for (const size of [280, 256, 256, 256, 40]) {
      writeFullTree(bw, size);
    }
  }
  bw.put(0, 32); // 1x1 ARGB literal symbols
  const hdr = Buffer.alloc(5);
  hdr[0] = 0x2f;
  hdr.writeUInt32LE(0, 1); // 1x1
  const vp8l = wrapRiffChunk('VP8L', Buffer.concat([hdr, bw.toBytes()]));
  const riff = Buffer.alloc(12 + vp8l.byteLength);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + vp8l.byteLength, 4);
  riff.write('WEBP', 8, 'ascii');
  vp8l.copy(riff, 12);
  return Uint8Array.from(riff);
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
