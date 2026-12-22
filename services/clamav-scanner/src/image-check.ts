import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { inflateSync } from 'node:zlib';

/**
 * 画像形式の本体構造と資源上限を検証する。
 * ClamAV は壊れた画像でもウイルス未検出（OK）を返すため、
 * 本体が欠落・破損した画像は corrupted_image（422）、
 * 寸法・累積画素・フレーム数・符号表メモリ・復号時間の上限超えは image_limits_exceeded（413）、
 * 構造検証に対応しない形式（HEIC/HEIF 等）は unsupported_image_format（415）として clean にしない。
 */
export type ImageIntegrityResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'corrupted_image' | 'unsupported_image_format' | 'image_limits_exceeded';
    };

export const MAX_IMAGE_SIDE = 20_000;
export const MAX_WEBP_SIDE = 16_384;
export const MAX_FRAME_PIXELS = 25_000_000;
export const MAX_TOTAL_DECODED_PIXELS = 32_000_000;
export const MAX_INFLATED_PNG_BYTES = 64 * 1024 * 1024;
export const MAX_GIF_FRAMES = 256;
export const MAX_WEBP_ANIM_FRAMES = 64;
export const MAX_WEBP_HUFFMAN_GROUPS = 256;
export const MAX_WEBP_TOTAL_TREE_NODES = 131_072;
export const MAX_WEBP_DECODE_STEPS = 35_000_000;
export const DEFAULT_IMAGE_CHECK_TIMEOUT_MS = 2_000;

const WORKER_RESOURCE_LIMITS = {
  maxOldGenerationSizeMb: 96,
  maxYoungGenerationSizeMb: 24,
} as const;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const idx = (crc ^ (bytes[i] ?? 0)) & 0xff;
    crc = (CRC_TABLE[idx] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 0x1000000)
    + (((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0))
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset + 3] ?? 0) * 0x1000000)
    + (((bytes[offset + 2] ?? 0) << 16) | ((bytes[offset + 1] ?? 0) << 8) | (bytes[offset] ?? 0))
  );
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function pngSamplesPerPixel(colorType: number): number | null {
  switch (colorType) {
    case 0: return 1; // Grayscale
    case 2: return 3; // Truecolor
    case 3: return 1; // Indexed
    case 4: return 2; // Grayscale + Alpha
    case 6: return 4; // Truecolor + Alpha
    default: return null;
  }
}

function isValidPngBitDepth(colorType: number, bitDepth: number): boolean {
  if (colorType === 0) return [1, 2, 4, 8, 16].includes(bitDepth);
  if (colorType === 3) return [1, 2, 4, 8].includes(bitDepth);
  return bitDepth === 8 || bitDepth === 16;
}

function verifyPng(bytes: Uint8Array): ImageIntegrityResult {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.byteLength < 33) return { ok: false, reason: 'corrupted_image' };
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[i] !== sig[i]) return { ok: false, reason: 'corrupted_image' };
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let sawIhdr = false;
  let sawPlte = false;
  let sawIend = false;
  const idatParts: Uint8Array[] = [];

  while (offset + 12 <= bytes.byteLength) {
    const length = readUint32BE(bytes, offset);
    const chunkType = asciiAt(bytes, offset + 4, 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const nextOffset = dataEnd + 4;
    if (nextOffset > bytes.byteLength) return { ok: false, reason: 'corrupted_image' };

    const storedCrc = readUint32BE(bytes, dataEnd);
    const computedCrc = crc32(bytes.subarray(offset + 4, dataEnd));
    if (storedCrc !== computedCrc) return { ok: false, reason: 'corrupted_image' };

    if (chunkType === 'IHDR') {
      if (offset !== 8 || length !== 13) return { ok: false, reason: 'corrupted_image' };
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
      bitDepth = bytes[dataStart + 8] ?? 0;
      colorType = bytes[dataStart + 9] ?? 255;
      const compression = bytes[dataStart + 10] ?? 255;
      const filter = bytes[dataStart + 11] ?? 255;
      interlace = bytes[dataStart + 12] ?? 255;
      if (width < 1 || height < 1) return { ok: false, reason: 'corrupted_image' };
      if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      if (pngSamplesPerPixel(colorType) === null || !isValidPngBitDepth(colorType, bitDepth)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_FRAME_PIXELS) {
        return { ok: false, reason: 'image_limits_exceeded' };
      }
      sawIhdr = true;
    } else if (chunkType === 'PLTE') {
      if (length === 0 || length % 3 !== 0) return { ok: false, reason: 'corrupted_image' };
      sawPlte = true;
    } else if (chunkType === 'IDAT') {
      if (!sawIhdr) return { ok: false, reason: 'corrupted_image' };
      if (length > 0) idatParts.push(bytes.subarray(dataStart, dataEnd));
    } else if (chunkType === 'IEND') {
      if (length !== 0 || nextOffset !== bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
      sawIend = true;
      break;
    }
    offset = nextOffset;
  }

  if (!sawIhdr || !sawIend || idatParts.length === 0) return { ok: false, reason: 'corrupted_image' };
  if (colorType === 3 && !sawPlte) return { ok: false, reason: 'corrupted_image' };

  const samples = pngSamplesPerPixel(colorType)!;
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatParts), { maxOutputLength: MAX_INFLATED_PNG_BYTES });
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ERR_BUFFER_TOO_LARGE') {
      return { ok: false, reason: 'image_limits_exceeded' };
    }
    return { ok: false, reason: 'corrupted_image' };
  }
  if (interlace === 0) {
    const rowBytes = Math.ceil((width * samples * bitDepth) / 8);
    const expectedBytes = height * (1 + rowBytes);
    if (inflated.byteLength !== expectedBytes) return { ok: false, reason: 'corrupted_image' };
  } else if (inflated.byteLength === 0) {
    return { ok: false, reason: 'corrupted_image' };
  }
  return { ok: true };
}

function verifyJpeg(bytes: Uint8Array): ImageIntegrityResult {
  if (bytes.byteLength < 32) return { ok: false, reason: 'corrupted_image' };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return { ok: false, reason: 'corrupted_image' };
  if (bytes[bytes.byteLength - 2] !== 0xff || bytes[bytes.byteLength - 1] !== 0xd9) {
    return { ok: false, reason: 'corrupted_image' };
  }

  let offset = 2;
  let sawDqt = false;
  let sawSof = false;
  let sofComponents = 0;
  let sawSos = false;

  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return { ok: false, reason: 'corrupted_image' };
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
    const marker = bytes[offset] ?? 0;
    offset += 1;

    if (marker === 0xd9) {
      return sawDqt && sawSof && sawSos && offset === bytes.byteLength
        ? { ok: true }
        : { ok: false, reason: 'corrupted_image' };
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.byteLength) return { ok: false, reason: 'corrupted_image' };

    if (marker === 0xdb) {
      if (segLen < 67) return { ok: false, reason: 'corrupted_image' };
      sawDqt = true;
    } else if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segLen < 8) return { ok: false, reason: 'corrupted_image' };
      const precision = bytes[offset + 2] ?? 0;
      const height = readUint16BE(bytes, offset + 3);
      const width = readUint16BE(bytes, offset + 5);
      const components = bytes[offset + 7] ?? 0;
      if ((precision !== 8 && precision !== 12) || width < 1 || height < 1) {
        return { ok: false, reason: 'corrupted_image' };
      }
      if (components !== 1 && components !== 3 && components !== 4) {
        return { ok: false, reason: 'corrupted_image' };
      }
      if (segLen !== 8 + components * 3) return { ok: false, reason: 'corrupted_image' };
      if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_FRAME_PIXELS) {
        return { ok: false, reason: 'image_limits_exceeded' };
      }
      sofComponents = components;
      sawSof = true;
    } else if (marker === 0xda) {
      if (!sawSof) return { ok: false, reason: 'corrupted_image' };
      const scanComponents = bytes[offset + 2] ?? 0;
      if (scanComponents < 1 || scanComponents > sofComponents) return { ok: false, reason: 'corrupted_image' };
      if (segLen !== 6 + scanComponents * 2) return { ok: false, reason: 'corrupted_image' };
      offset += segLen;

      // エントロピー符号化データ本体を次のマーカーまで走査する
      const scanStart = offset;
      let foundNextMarker = false;
      while (offset < bytes.byteLength) {
        if (bytes[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        let ffEnd = offset;
        while (ffEnd < bytes.byteLength && bytes[ffEnd] === 0xff) ffEnd += 1;
        if (ffEnd >= bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
        const nextByte = bytes[ffEnd] ?? 0;
        if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
          offset = ffEnd + 1;
          continue;
        }
        // 実マーカーに到達（少なくとも 1 バイト以上の符号化本体が必要）
        if (offset === scanStart) return { ok: false, reason: 'corrupted_image' };
        sawSos = true;
        foundNextMarker = true;
        break;
      }
      if (!foundNextMarker) return { ok: false, reason: 'corrupted_image' };
      continue;
    }

    offset += segLen;
  }

  return { ok: false, reason: 'corrupted_image' };
}

function readGifSubBlocks(
  bytes: Uint8Array,
  startOffset: number,
  collectPayload: boolean,
): { nextOffset: number; payloadBytes: number; payload: Uint8Array } | null {
  let offset = startOffset;
  let payloadBytes = 0;
  const chunks: Uint8Array[] = [];
  while (offset < bytes.byteLength) {
    const blockSize = bytes[offset] ?? 0;
    offset += 1;
    if (blockSize === 0) {
      let payload = new Uint8Array(0);
      if (collectPayload) {
        payload = new Uint8Array(payloadBytes);
        let writeOffset = 0;
        for (const chunk of chunks) {
          payload.set(chunk, writeOffset);
          writeOffset += chunk.byteLength;
        }
      }
      return { nextOffset: offset, payloadBytes, payload };
    }
    if (offset + blockSize > bytes.byteLength) return null;
    if (collectPayload) {
      chunks.push(bytes.subarray(offset, offset + blockSize));
    }
    payloadBytes += blockSize;
    offset += blockSize;
  }
  return null;
}

/**
 * GIF 画像フレームの可変長ビット LZW データを実際に復号し、
 * 未定義コード参照・途中欠損・EOI 欠落・画素数不一致・末尾ゴミを拒否する。
 */
function decodeGifLzw(data: Uint8Array, minCodeSize: number, expectedPixels: number): boolean {
  if (minCodeSize < 2 || minCodeSize > 8 || expectedPixels < 1 || data.byteLength < 1) {
    return false;
  }
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const firstFreeCode = clearCode + 2;

  let codeSize = minCodeSize + 1;
  let nextCode = firstFreeCode;
  const codeLengths = new Int32Array(4096);
  for (let i = 0; i < clearCode; i += 1) {
    codeLengths[i] = 1;
  }

  let bitPos = 0;
  const totalBits = data.byteLength * 8;
  let prevCode = -1;
  let outputPixels = 0;
  let sawEndCode = false;

  while (true) {
    if (bitPos + codeSize > totalBits) {
      // 全画素を正常復号済みで EOI コードだけ省略された最小 GIF は許容し、画素不足の途中欠損は拒否する
      if (outputPixels === expectedPixels) {
        break;
      }
      return false;
    }
    let code = 0;
    for (let bit = 0; bit < codeSize; bit += 1) {
      const byteIndex = (bitPos + bit) >>> 3;
      const bitIndex = (bitPos + bit) & 7;
      if ((((data[byteIndex] ?? 0) >>> bitIndex) & 1) !== 0) {
        code |= 1 << bit;
      }
    }
    bitPos += codeSize;

    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      nextCode = firstFreeCode;
      prevCode = -1;
      continue;
    }
    if (code === endCode) {
      sawEndCode = true;
      break;
    }

    if (prevCode === -1) {
      if (code >= clearCode) return false;
      outputPixels += 1;
      if (outputPixels > expectedPixels) return false;
      prevCode = code;
      continue;
    }

    if (code > nextCode || code >= 4096) {
      return false;
    }
    const prevLen = codeLengths[prevCode] ?? 0;
    const decodedLen = code === nextCode ? prevLen + 1 : (codeLengths[code] ?? 0);
    if (decodedLen <= 0) {
      return false;
    }
    outputPixels += decodedLen;
    if (outputPixels > expectedPixels) {
      return false;
    }

    if (nextCode < 4096) {
      codeLengths[nextCode] = prevLen + 1;
      nextCode += 1;
      if (nextCode === (1 << codeSize) && codeSize < 12) {
        codeSize += 1;
      }
    }
    prevCode = code;
  }

  if (outputPixels !== expectedPixels) {
    return false;
  }
  if (sawEndCode) {
    const consumedBytes = Math.ceil(bitPos / 8);
    const trailingBytes = data.byteLength - consumedBytes;
    if (trailingBytes > 1) {
      return false;
    }
    if (trailingBytes === 1 && (data[consumedBytes] ?? 0) !== 0) {
      return false;
    }
  }
  return true;
}

function verifyGif(bytes: Uint8Array): ImageIntegrityResult {
  if (bytes.byteLength < 26) return { ok: false, reason: 'corrupted_image' };
  const header = asciiAt(bytes, 0, 6);
  if (header !== 'GIF87a' && header !== 'GIF89a') return { ok: false, reason: 'corrupted_image' };

  const width = readUint16LE(bytes, 6);
  const height = readUint16LE(bytes, 8);
  const lsdPacked = bytes[10] ?? 0;
  if (width < 1 || height < 1) return { ok: false, reason: 'corrupted_image' };
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_FRAME_PIXELS) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }

  let offset = 13;
  if ((lsdPacked & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((lsdPacked & 0x07) + 1));
    if (offset + gctSize > bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
    offset += gctSize;
  }

  let frameCount = 0;
  let totalPixels = 0;
  while (offset < bytes.byteLength) {
    const introducer = bytes[offset] ?? 0;
    offset += 1;

    if (introducer === 0x3b) {
      return frameCount > 0 && offset === bytes.byteLength
        ? { ok: true }
        : { ok: false, reason: 'corrupted_image' };
    }
    if (introducer === 0x21) {
      if (offset >= bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
      offset += 1;
      const skipped = readGifSubBlocks(bytes, offset, false);
      if (!skipped) return { ok: false, reason: 'corrupted_image' };
      offset = skipped.nextOffset;
      continue;
    }
    if (introducer === 0x2c) {
      if (offset + 9 > bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
      const imgWidth = readUint16LE(bytes, offset + 4);
      const imgHeight = readUint16LE(bytes, offset + 6);
      const imgPacked = bytes[offset + 8] ?? 0;
      if (imgWidth < 1 || imgHeight < 1) return { ok: false, reason: 'corrupted_image' };
      const expectedPixels = imgWidth * imgHeight;
      frameCount += 1;
      totalPixels += expectedPixels;
      if (
        frameCount > MAX_GIF_FRAMES
        || imgWidth > MAX_IMAGE_SIDE
        || imgHeight > MAX_IMAGE_SIDE
        || expectedPixels > MAX_FRAME_PIXELS
        || totalPixels > MAX_TOTAL_DECODED_PIXELS
      ) {
        return { ok: false, reason: 'image_limits_exceeded' };
      }
      offset += 9;
      if ((imgPacked & 0x80) !== 0) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        if (offset + lctSize > bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
        offset += lctSize;
      }
      if (offset >= bytes.byteLength) return { ok: false, reason: 'corrupted_image' };
      const lzwMinCodeSize = bytes[offset] ?? 0;
      if (lzwMinCodeSize < 2 || lzwMinCodeSize > 8) return { ok: false, reason: 'corrupted_image' };
      offset += 1;
      const lzwBlocks = readGifSubBlocks(bytes, offset, true);
      if (!lzwBlocks || lzwBlocks.payloadBytes < 1) return { ok: false, reason: 'corrupted_image' };
      if (!decodeGifLzw(lzwBlocks.payload, lzwMinCodeSize, expectedPixels)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      offset = lzwBlocks.nextOffset;
      continue;
    }
    return { ok: false, reason: 'corrupted_image' };
  }

  return { ok: false, reason: 'corrupted_image' };
}

const VP8L_CODE_LENGTH_CODE_ORDER = [
  17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
] as const;

const VP8L_DISTANCE_MAP: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 0], [1, 1], [-1, 1], [0, 2], [2, 0], [1, 2], [-1, 2],
  [2, 1], [-2, 1], [2, 2], [-2, 2], [0, 3], [3, 0], [1, 3], [-1, 3],
  [3, 1], [-3, 1], [2, 3], [-2, 3], [3, 2], [-3, 2], [0, 4], [4, 0],
  [1, 4], [-1, 4], [4, 1], [-4, 1], [3, 3], [-3, 3], [2, 4], [-2, 4],
  [4, 2], [-4, 2], [0, 5], [3, 4], [-3, 4], [4, 3], [-4, 3], [5, 0],
  [1, 5], [-1, 5], [5, 1], [-5, 1], [2, 5], [-2, 5], [5, 2], [-5, 2],
  [4, 4], [-4, 4], [3, 5], [-3, 5], [5, 3], [-5, 3], [0, 6], [6, 0],
  [1, 6], [-1, 6], [6, 1], [-6, 1], [2, 6], [-2, 6], [6, 2], [-6, 2],
  [4, 5], [-4, 5], [5, 4], [-5, 4], [3, 6], [-3, 6], [6, 3], [-6, 3],
  [0, 7], [7, 0], [1, 7], [-1, 7], [5, 5], [-5, 5], [7, 1], [-7, 1],
  [4, 6], [-4, 6], [6, 4], [-6, 4], [2, 7], [-2, 7], [7, 2], [-7, 2],
  [3, 7], [-3, 7], [7, 3], [-7, 3], [5, 6], [-5, 6], [6, 5], [-6, 5],
  [8, 0], [4, 7], [-4, 7], [7, 4], [-7, 4], [8, 1], [8, 2], [6, 6],
  [-6, 6], [8, 3], [5, 7], [-5, 7], [7, 5], [-7, 5], [8, 4], [6, 7],
  [-6, 7], [7, 6], [-7, 6], [8, 5], [7, 7], [-7, 7], [8, 6], [8, 7],
];

interface WebpDecodeBudget {
  remainingPixels: number;
  remainingTreeNodes: number;
  remainingSteps: number;
  remainingFrames: number;
}

function createWebpDecodeBudget(): WebpDecodeBudget {
  return {
    remainingPixels: MAX_TOTAL_DECODED_PIXELS,
    remainingTreeNodes: MAX_WEBP_TOTAL_TREE_NODES,
    remainingSteps: MAX_WEBP_DECODE_STEPS,
    remainingFrames: MAX_WEBP_ANIM_FRAMES,
  };
}

class Vp8lBitReader {
  readonly bytes: Uint8Array;
  bitPos: number;
  readonly maxBits: number;
  failed = false;

  constructor(bytes: Uint8Array, startByte: number) {
    this.bytes = bytes;
    this.bitPos = startByte * 8;
    this.maxBits = bytes.byteLength * 8;
  }

  readBits(n: number): number {
    if (n === 0) return 0;
    if (this.bitPos + n > this.maxBits) {
      this.failed = true;
      return 0;
    }
    let val = 0;
    for (let i = 0; i < n; i += 1) {
      const p = this.bitPos + i;
      if ((((this.bytes[p >>> 3] ?? 0) >>> (p & 7)) & 1) !== 0) {
        val |= 1 << i;
      }
    }
    this.bitPos += n;
    return val >>> 0;
  }
}

type Vp8lHuffmanTree =
  | { kind: 'single'; symbol: number }
  | { kind: 'multi'; left: Int16Array; right: Int16Array; sym: Int16Array };

type Vp8lTreeBuildResult =
  | { ok: true; tree: Vp8lHuffmanTree }
  | { ok: false; reason: 'corrupted_image' | 'image_limits_exceeded' };

function buildVp8lCanonicalTree(
  codeLengths: Int32Array,
  maxBits: number,
  budget: WebpDecodeBudget,
): Vp8lTreeBuildResult {
  const counts = new Int32Array(maxBits + 1);
  let nonZero = 0;
  let singleSym = -1;
  for (let s = 0; s < codeLengths.length; s += 1) {
    const len = codeLengths[s] ?? 0;
    if (len < 0 || len > maxBits) return { ok: false, reason: 'corrupted_image' };
    if (len > 0) {
      counts[len] = (counts[len] ?? 0) + 1;
      nonZero += 1;
      singleSym = s;
    }
  }
  if (nonZero === 0) return { ok: false, reason: 'corrupted_image' };
  if (nonZero === 1) {
    return { ok: true, tree: { kind: 'single', symbol: singleSym } };
  }

  let space = 1 << maxBits;
  for (let bits = 1; bits <= maxBits; bits += 1) {
    space -= (counts[bits] ?? 0) * (1 << (maxBits - bits));
    if (space < 0) return { ok: false, reason: 'corrupted_image' };
  }
  if (space !== 0) return { ok: false, reason: 'corrupted_image' };

  // Kraft 和 === 1 の完全二分ハフマン木のノード数は厳密に 2 * nonZero - 1。確保前に上限判定する
  const exactNodes = 2 * nonZero - 1;
  if (exactNodes > 32_767 || exactNodes > budget.remainingTreeNodes) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }
  budget.remainingTreeNodes -= exactNodes;

  const nextCode = new Int32Array(maxBits + 1);
  let code = 0;
  for (let bits = 1; bits <= maxBits; bits += 1) {
    code = (code + (counts[bits - 1] ?? 0)) << 1;
    nextCode[bits] = code;
  }

  const left = new Int16Array(exactNodes).fill(-1);
  const right = new Int16Array(exactNodes).fill(-1);
  const sym = new Int16Array(exactNodes).fill(-1);
  let nodeCount = 1;

  for (let s = 0; s < codeLengths.length; s += 1) {
    const len = codeLengths[s] ?? 0;
    if (len === 0) continue;
    const c = nextCode[len] ?? 0;
    nextCode[len] = c + 1;
    let node = 0;
    for (let b = len - 1; b >= 0; b -= 1) {
      const bit = (c >>> b) & 1;
      let next = bit === 0 ? (left[node] ?? -1) : (right[node] ?? -1);
      if (next === -1) {
        if (nodeCount >= exactNodes) return { ok: false, reason: 'corrupted_image' };
        next = nodeCount;
        nodeCount += 1;
        if (bit === 0) left[node] = next;
        else right[node] = next;
      }
      node = next;
    }
    if ((sym[node] ?? -1) !== -1) return { ok: false, reason: 'corrupted_image' };
    sym[node] = s;
  }

  if (nodeCount !== exactNodes) {
    return { ok: false, reason: 'corrupted_image' };
  }

  return {
    ok: true,
    tree: { kind: 'multi', left, right, sym },
  };
}

function decodeVp8lSymbol(tree: Vp8lHuffmanTree, br: Vp8lBitReader): number {
  if (tree.kind === 'single') return tree.symbol;
  let node = 0;
  while ((tree.sym[node] ?? -1) === -1) {
    const bit = br.readBits(1);
    if (br.failed) return -1;
    node = bit === 0 ? (tree.left[node] ?? -1) : (tree.right[node] ?? -1);
    if (node === -1) {
      br.failed = true;
      return -1;
    }
  }
  return tree.sym[node] ?? -1;
}

function readVp8lPrefixCode(
  br: Vp8lBitReader,
  alphabetSize: number,
  budget: WebpDecodeBudget,
): Vp8lTreeBuildResult {
  const simple = br.readBits(1);
  if (br.failed) return { ok: false, reason: 'corrupted_image' };
  if (simple === 1) {
    const numSymbols = br.readBits(1) + 1;
    const isFirst8Bits = br.readBits(1);
    const s0 = br.readBits(isFirst8Bits === 1 ? 8 : 1);
    if (br.failed || s0 >= alphabetSize) return { ok: false, reason: 'corrupted_image' };
    if (numSymbols === 1) return { ok: true, tree: { kind: 'single', symbol: s0 } };
    const s1 = br.readBits(8);
    if (br.failed || s1 >= alphabetSize) return { ok: false, reason: 'corrupted_image' };
    // RFC 9649 §3.7.1・§3.7.2.1.1: 重複する2記号は単一葉として扱い、異なる2記号は正準符号順で配置する
    if (s0 === s1) {
      return { ok: true, tree: { kind: 'single', symbol: s0 } };
    }
    if (budget.remainingTreeNodes < 3) {
      return { ok: false, reason: 'image_limits_exceeded' };
    }
    budget.remainingTreeNodes -= 3;
    const low = s0 < s1 ? s0 : s1;
    const high = s0 < s1 ? s1 : s0;
    return {
      ok: true,
      tree: {
        kind: 'multi',
        left: Int16Array.from([1, -1, -1]),
        right: Int16Array.from([2, -1, -1]),
        sym: Int16Array.from([-1, low, high]),
      },
    };
  }

  const numCodeLengths = br.readBits(4) + 4;
  if (br.failed) return { ok: false, reason: 'corrupted_image' };
  const clLengths = new Int32Array(19);
  for (let i = 0; i < numCodeLengths; i += 1) {
    const target = VP8L_CODE_LENGTH_CODE_ORDER[i];
    if (target === undefined) return { ok: false, reason: 'corrupted_image' };
    clLengths[target] = br.readBits(3);
  }
  if (br.failed) return { ok: false, reason: 'corrupted_image' };
  const clTreeRes = buildVp8lCanonicalTree(clLengths, 7, budget);
  if (!clTreeRes.ok) return clTreeRes;
  const clTree = clTreeRes.tree;

  let maxSymbol = alphabetSize;
  if (br.readBits(1) === 1) {
    const lengthNbits = 2 + 2 * br.readBits(3);
    maxSymbol = 2 + br.readBits(lengthNbits);
    if (br.failed || maxSymbol > alphabetSize) return { ok: false, reason: 'corrupted_image' };
  }
  if (br.failed) return { ok: false, reason: 'corrupted_image' };

  const codeLengths = new Int32Array(alphabetSize);
  let symbol = 0;
  let prevCodeLen = 8;
  let remaining = maxSymbol;
  while (symbol < alphabetSize && remaining > 0) {
    remaining -= 1;
    const codeLen = decodeVp8lSymbol(clTree, br);
    if (br.failed || codeLen < 0) return { ok: false, reason: 'corrupted_image' };
    if (codeLen < 16) {
      codeLengths[symbol] = codeLen;
      symbol += 1;
      if (codeLen !== 0) prevCodeLen = codeLen;
    } else if (codeLen === 16) {
      const repeat = 3 + br.readBits(2);
      if (br.failed || symbol + repeat > alphabetSize) return { ok: false, reason: 'corrupted_image' };
      for (let k = 0; k < repeat; k += 1) {
        codeLengths[symbol] = prevCodeLen;
        symbol += 1;
      }
    } else {
      const repeat = codeLen === 17 ? (3 + br.readBits(3)) : (11 + br.readBits(7));
      if (br.failed || symbol + repeat > alphabetSize) return { ok: false, reason: 'corrupted_image' };
      symbol += repeat;
    }
  }
  return buildVp8lCanonicalTree(codeLengths, 15, budget);
}

function readVp8lPrefixExtra(prefixCode: number, br: Vp8lBitReader): number {
  if (prefixCode < 4) return prefixCode + 1;
  const extraBits = (prefixCode - 2) >>> 1;
  const offset = ((2 + (prefixCode & 1)) << extraBits) + 1;
  return offset + br.readBits(extraBits);
}

function vp8lSubsampleSize(size: number, bits: number): number {
  return (size + (1 << bits) - 1) >>> bits;
}

type Vp8lEntropyResult =
  | { ok: true; pixels: Uint32Array }
  | { ok: false; reason: 'corrupted_image' | 'image_limits_exceeded' };

function decodeVp8lEntropyImage(
  br: Vp8lBitReader,
  xsize: number,
  ysize: number,
  isLevel0: boolean,
  collectPixels: boolean,
  budget: WebpDecodeBudget,
): Vp8lEntropyResult {
  if (xsize < 1 || ysize < 1) return { ok: false, reason: 'corrupted_image' };
  const totalPixels = xsize * ysize;
  if (!Number.isSafeInteger(totalPixels) || xsize > MAX_WEBP_SIDE || ysize > MAX_WEBP_SIDE) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }
  if (totalPixels > MAX_FRAME_PIXELS || totalPixels > budget.remainingPixels) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }
  budget.remainingPixels -= totalPixels;

  const useColorCache = br.readBits(1);
  if (br.failed) return { ok: false, reason: 'corrupted_image' };
  let cacheBits = 0;
  let cacheSize = 0;
  if (useColorCache === 1) {
    cacheBits = br.readBits(4);
    if (br.failed || cacheBits < 1 || cacheBits > 11) return { ok: false, reason: 'corrupted_image' };
    cacheSize = 1 << cacheBits;
  }

  let numGroups = 1;
  let prefixBits = 0;
  let metaXsize = 0;
  let metaGroups: Uint16Array | null = null;
  if (isLevel0) {
    const useMetaPrefix = br.readBits(1);
    if (br.failed) return { ok: false, reason: 'corrupted_image' };
    if (useMetaPrefix === 1) {
      prefixBits = br.readBits(3) + 2;
      if (br.failed) return { ok: false, reason: 'corrupted_image' };
      metaXsize = vp8lSubsampleSize(xsize, prefixBits);
      const metaYsize = vp8lSubsampleSize(ysize, prefixBits);
      const metaRes = decodeVp8lEntropyImage(br, metaXsize, metaYsize, false, true, budget);
      if (!metaRes.ok) return metaRes;
      const metaPixels = metaRes.pixels;
      metaGroups = new Uint16Array(metaPixels.length);
      let maxGroup = 0;
      for (let i = 0; i < metaPixels.length; i += 1) {
        const group = ((metaPixels[i] ?? 0) >>> 8) & 0xffff;
        metaGroups[i] = group;
        if (group > maxGroup) maxGroup = group;
      }
      numGroups = maxGroup + 1;
      if (numGroups > 16_384) return { ok: false, reason: 'corrupted_image' };
      if (numGroups > MAX_WEBP_HUFFMAN_GROUPS) {
        return { ok: false, reason: 'image_limits_exceeded' };
      }
    }
  }

  const alphabets = [256 + 24 + cacheSize, 256, 256, 256, 40] as const;
  const groups: Array<readonly [Vp8lHuffmanTree, Vp8lHuffmanTree, Vp8lHuffmanTree, Vp8lHuffmanTree, Vp8lHuffmanTree]> = [];
  for (let g = 0; g < numGroups; g += 1) {
    const t0 = readVp8lPrefixCode(br, alphabets[0], budget);
    if (!t0.ok) return t0;
    const t1 = readVp8lPrefixCode(br, alphabets[1], budget);
    if (!t1.ok) return t1;
    const t2 = readVp8lPrefixCode(br, alphabets[2], budget);
    if (!t2.ok) return t2;
    const t3 = readVp8lPrefixCode(br, alphabets[3], budget);
    if (!t3.ok) return t3;
    const t4 = readVp8lPrefixCode(br, alphabets[4], budget);
    if (!t4.ok) return t4;
    groups.push([t0.tree, t1.tree, t2.tree, t3.tree, t4.tree]);
  }

  // 単一グループの全 ARGB チャネルが 0 ビット単一葉リテラルの場合、画素配列不要なら O(1) で検証完了する
  if (!collectPixels && !metaGroups) {
    const only = groups[0];
    if (
      only
      && only[0].kind === 'single'
      && only[0].symbol < 256
      && only[1].kind === 'single'
      && only[2].kind === 'single'
      && only[3].kind === 'single'
    ) {
      return { ok: true, pixels: new Uint32Array(0) };
    }
  }

  const pixels = collectPixels ? new Uint32Array(totalPixels) : null;
  const cache = collectPixels && cacheSize > 0 ? new Uint32Array(cacheSize) : null;
  let pos = 0;
  while (pos < totalPixels) {
    if (budget.remainingSteps <= 0) {
      return { ok: false, reason: 'image_limits_exceeded' };
    }
    budget.remainingSteps -= 1;

    let groupIdx = 0;
    if (metaGroups) {
      const x = pos % xsize;
      const y = (pos - x) / xsize;
      groupIdx = metaGroups[(y >>> prefixBits) * metaXsize + (x >>> prefixBits)] ?? 0;
    }
    const trees = groups[groupIdx];
    if (!trees) return { ok: false, reason: 'corrupted_image' };

    if (
      !collectPixels
      && trees[0].kind === 'single'
      && trees[0].symbol < 256
      && trees[1].kind === 'single'
      && trees[2].kind === 'single'
      && trees[3].kind === 'single'
    ) {
      if (metaGroups) {
        const x = pos % xsize;
        const nextTileX = Math.min(xsize, ((x >>> prefixBits) + 1) << prefixBits);
        pos += nextTileX - x;
      } else {
        pos = totalPixels;
      }
      continue;
    }

    const green = decodeVp8lSymbol(trees[0], br);
    if (br.failed || green < 0) return { ok: false, reason: 'corrupted_image' };
    if (green < 256) {
      const red = decodeVp8lSymbol(trees[1], br);
      const blue = decodeVp8lSymbol(trees[2], br);
      const alpha = decodeVp8lSymbol(trees[3], br);
      if (br.failed || red < 0 || blue < 0 || alpha < 0) {
        return { ok: false, reason: 'corrupted_image' };
      }
      if (pixels) {
        const argb = ((alpha << 24) | (red << 16) | (green << 8) | blue) >>> 0;
        pixels[pos] = argb;
        if (cache) {
          cache[Math.imul(0x1e35a7bd, argb) >>> (32 - cacheBits)] = argb;
        }
      }
      pos += 1;
    } else if (green < 280) {
      const length = readVp8lPrefixExtra(green - 256, br);
      const distSym = decodeVp8lSymbol(trees[4], br);
      if (br.failed || distSym < 0) return { ok: false, reason: 'corrupted_image' };
      const planeCode = readVp8lPrefixExtra(distSym, br);
      if (br.failed) return { ok: false, reason: 'corrupted_image' };
      let dist: number;
      if (planeCode > 120) {
        dist = planeCode - 120;
      } else {
        const pair = VP8L_DISTANCE_MAP[planeCode - 1];
        if (!pair) return { ok: false, reason: 'corrupted_image' };
        dist = pair[1] * xsize + pair[0];
        if (dist < 1) dist = 1;
      }
      if (dist < 1 || dist > pos || pos + length > totalPixels) {
        return { ok: false, reason: 'corrupted_image' };
      }
      if (pixels) {
        if (length > budget.remainingSteps) {
          return { ok: false, reason: 'image_limits_exceeded' };
        }
        budget.remainingSteps -= length;
        for (let k = 0; k < length; k += 1) {
          const argb = pixels[pos + k - dist] ?? 0;
          pixels[pos + k] = argb;
          if (cache) {
            cache[Math.imul(0x1e35a7bd, argb) >>> (32 - cacheBits)] = argb;
          }
        }
      }
      pos += length;
    } else {
      if (green - 280 >= cacheSize) return { ok: false, reason: 'corrupted_image' };
      if (pixels && cache) {
        pixels[pos] = cache[green - 280] ?? 0;
      }
      pos += 1;
    }
  }

  return { ok: true, pixels: pixels ?? new Uint32Array(0) };
}

function decodeVp8lBitstream(
  chunk: Uint8Array,
  startByte: number,
  width: number,
  height: number,
  budget: WebpDecodeBudget,
): ImageIntegrityResult {
  if (width < 1 || height < 1) return { ok: false, reason: 'corrupted_image' };
  if (width > MAX_WEBP_SIDE || height > MAX_WEBP_SIDE || width * height > MAX_FRAME_PIXELS) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }

  const br = new Vp8lBitReader(chunk, startByte);
  let transformedWidth = width;
  let seenTransforms = 0;
  while (br.readBits(1) === 1) {
    if (br.failed) return { ok: false, reason: 'corrupted_image' };
    const transformType = br.readBits(2);
    if (br.failed || (seenTransforms & (1 << transformType)) !== 0) {
      return { ok: false, reason: 'corrupted_image' };
    }
    seenTransforms |= 1 << transformType;

    if (transformType === 0 || transformType === 1) {
      const sizeBits = br.readBits(3) + 2;
      if (br.failed) return { ok: false, reason: 'corrupted_image' };
      const subW = vp8lSubsampleSize(transformedWidth, sizeBits);
      const subH = vp8lSubsampleSize(height, sizeBits);
      const subRes = decodeVp8lEntropyImage(br, subW, subH, false, false, budget);
      if (!subRes.ok) return subRes;
    } else if (transformType === 3) {
      const colorTableSize = br.readBits(8) + 1;
      if (br.failed) return { ok: false, reason: 'corrupted_image' };
      const palRes = decodeVp8lEntropyImage(br, colorTableSize, 1, false, false, budget);
      if (!palRes.ok) return palRes;
      const widthBits = colorTableSize <= 2 ? 3 : colorTableSize <= 4 ? 2 : colorTableSize <= 16 ? 1 : 0;
      if (widthBits > 0) {
        transformedWidth = vp8lSubsampleSize(transformedWidth, widthBits);
      }
    }
  }
  if (br.failed) return { ok: false, reason: 'corrupted_image' };

  const mainRes = decodeVp8lEntropyImage(br, transformedWidth, height, true, false, budget);
  if (!mainRes.ok) return mainRes;

  const consumedBytes = Math.ceil(br.bitPos / 8);
  const trailingBytes = chunk.byteLength - consumedBytes;
  if (trailingBytes < 0 || trailingBytes > 1) return { ok: false, reason: 'corrupted_image' };
  if (trailingBytes === 1 && (chunk[consumedBytes] ?? 0) !== 0) {
    return { ok: false, reason: 'corrupted_image' };
  }
  const remBits = br.bitPos & 7;
  if (remBits !== 0 && ((chunk[consumedBytes - 1] ?? 0) >>> remBits) !== 0) {
    return { ok: false, reason: 'corrupted_image' };
  }

  return { ok: true };
}

type DecodedDimensionsResult =
  | { ok: true; width: number; height: number }
  | { ok: false; reason: 'corrupted_image' | 'image_limits_exceeded' };

/**
 * RFC 9649（WebP Lossless）に従って先に寸法上限を検査した上で、
 * 変換画像・ハフマン符号表・LZ77 後方参照・色キャッシュを最終画素まで復号する。
 */
function decodeVp8lPayload(chunk: Uint8Array, budget: WebpDecodeBudget): DecodedDimensionsResult {
  if (chunk.byteLength < 6) return { ok: false, reason: 'corrupted_image' };
  if (chunk[0] !== 0x2f) return { ok: false, reason: 'corrupted_image' };
  const bits = readUint32LE(chunk, 1);
  const width = (bits & 0x3fff) + 1;
  const height = ((bits >>> 14) & 0x3fff) + 1;
  const version = (bits >>> 29) & 0x07;
  if (version !== 0 || width < 1 || height < 1) {
    return { ok: false, reason: 'corrupted_image' };
  }
  if (width > MAX_WEBP_SIDE || height > MAX_WEBP_SIDE || width * height > MAX_FRAME_PIXELS) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }

  const res = decodeVp8lBitstream(chunk, 5, width, height, budget);
  if (!res.ok) {
    return { ok: false, reason: res.reason === 'image_limits_exceeded' ? 'image_limits_exceeded' : 'corrupted_image' };
  }
  return { ok: true, width, height };
}

const VP8_COEFF_UPDATE_PROBS = Uint8Array.from(
  Buffer.from(
    '////////////////////////////////////////////sPb////////////f8fz///////////n9/f////////////T8///////////q/v7///////////3///////////////b+///////////v/f7///////////7//v////////////j+///////////7//7///////////////////////////3+///////////7/v7///////////7//v////////////79//7////////6//7//v////////7/////////////////////////////////////////////////////////2f/////////////h/PH9///+/////+r68fr9//3+//////7////////////f/v7//////////+79/v7///////////j+///////////5/v////////////////////////////3////////////3/v////////////////////////////3+///////////8//////////////////////////////7+///////////9//////////////////////////////79///////////6//////////////7/////////////////////////////////////////////////////////uvv6///////////q+/T+//////////v78/3+//7///////3+///////////s/f7///////////v9/f7+//////////7+///////////+/v7///////////////////////////7////////////+/v////////////7////////////////////////////+////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////+P/////////////6/vz+//////////j++f3///////////39///////////2/f3///////////z++/7+//////////78///////////4/v3///////////3//v7///////////v+///////////1+/7///////////39/v////////////v9///////////8/f7////////////+//////////////z////////////5//7//////////////v/////////////9///////////6///////////////////////////////////////////+////////////////////////////',
    'base64',
  ),
);

const VP8_DEFAULT_COEFF_PROBS = Uint8Array.from(
  Buffer.from(
    'gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA/Yj+/+TbgICAgIC9gfL/49X/24CAgGp+4/zW0f//gICAAWL4/+zi//+AgIC1he7+3er/moCAgE6GyvfGtP/bgICAAbn5//P/gICAgIC4lvf/7OCAgICAgE1u2P/s5oCAgICAAWX7//H/gICAgICqi/H87NH//4CAgCV0xPPk////gICAAcz+//X/gICAgIDPoPr/7oCAgICAgGZn5//Tq4CAgICAAZj8//D/gICAgICxh/P/6uGAgICAgFCB0//C4ICAgICAAQH/gICAgICAgID2Af+AgICAgICAgP+AgICAgICAgICAxiPt38G7oqCRmz6DLcbdrLDcnfzdAUQvktCVp92i/9+AAZXx/93g//+AgIC4jer93tz/x4CAgFFjtfKwvvnK//+AAYHo/dbF8sT//4BjedL6ycb/yoCAgBdbo/Kqu/fS//+AAcj2/+r/gICAgIBtsvH/5/X//4CAgCyCyf3NwP//gICAAYTv+9vR/6WAgIBeiOH72r7//4CAgBZkrvW6of/HgICAAbb5/+jrgICAgIB8j/H/4+qAgICAgCNNtfvB0//NgICAAZ33/+zn//+AgIB5jev/4eP//4CAgC1jvPvD2f/ggICAAQH7/9X/gICAgIDLAfj//4CAgICAgIkBsf/g/4CAgICA/Qn4+8/Q/8CAgICvDeDzwbn5xv//gEkRq92hs+yn/+qAAV/3/dS3//+AgIDvWvT609H//4CAgJtNw/i8w///gICAARjv+9rb/82AgIDJM9v/xLqAgICAgEUuvu/J2v/kgICAAb/7//+AgICAgIDfpfn/1f+AgICAgI18+P//gICAgICAARD4//+AgICAgIC+JOb/7P+AgICAgJUB/4CAgICAgICAAeL/gICAgICAgID3wP+AgICAgICAgPCA/4CAgICAgICAAYb8//+AgICAgIDVPvr//4CAgICAgDdd/4CAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAyhjV67q/3KDwr/9+Jrboqbjkrv+7gD0uituXsvCq/9iAAXDm+se/95///4CmbeT809f/roCAgCdNouistPWy//+AATTc9sbH+dz//4B8Sr/zt8H63f//gBhHgtuaqvO2//+AAbbh+dvw/+CAgICVluL82M3/q4CAgBxsqvK3wv7f//+AAVHm/MzL/8CAgIB7ZtH3vMT/6YCAgBRfmfOkrf/LgICAAd74/9jVgICAgICor/b8683//4CAgC901//T1P//gICAAXns/dTW//+AgICNVNX8ycr/24CAgCpQoPCiuf/NgICAAQH/gICAgICAgID0Af+AgICAgICAgO4B/4CAgICAgICA',
    'base64',
  ),
);

const VP8_KF_BMODE_PROBS = Uint8Array.from(
  Buffer.from(
    '53gwWXNxeJhwmLNAfqp2LkZfr0WPUFVSSJtnODoKq9q9EQ2YchoRoyzDFQqteRhQwxo+LEBVkEcKJqvVkCIaqi43E4igIc5HPxQIcnLQDAniUSgLYLZUHRAkhrdZiWJlaqWUSLtkgp1vIEtQQmanY0o+KOqAKTUJsvGNGghrSisakkmmMRedQSZpoDM0H3OAaE8MG9n/VxEHV0RHLHIzD7oXLykObra3FRHCQi0ZZsW9FxIWWFiTliouLcTNK2G3dVUmI7M9JzXIVxoVK+irOCIzaHJmHV1NJxxVqzqlWmJAIhZ0zhciK6ZJazYgGjMBUSsfRBlqFkCrJOFyIhMVZoS8EEx8PhJOX1U5MjAzwWUjn9dvWS5vPJQfrNvkFRJvcHFNVbP/JnhyKCoBxPXRChltWCsdjKbVJSuaPT8em0MtRAHRZFAIK5oBMxpHjk5OEP+AIsWrKSgFZtO3BAHdMzIRqNHAFxlSih8kqxumJizlQ1c6qVJzGjuzPztatDumXUmaKCgVdI/RIievLw8QtyLfMS23LhEhtwZiDyC3OS4WGIABNhElQSBJcxyAF4DNKAMJczPAEgbfVyUJcztNQBUvaDcs2gk2NYLiQFpGzSgpFxo5NjlwuAUpJqbVHiIahZh0CiCGJxM13RpyIEn/HwlB6gIPAXZJSyAMM8D/oCszWB8jQ2ZVN7pVOBUXbzvNLSXANyZGfElmASJifWIqWGhVda9SX1Q1WYBkcWUtS097LzOAUasBOREFR2Y5NSkxJiENeTlJGgFVKQpDik1uWi9ycxUCCmb/phcGZR0QClWAZcQaORIKZmbVIhQrdRQPJKOARAEaZj1HJSI1H/PARTxHJkl3HN4lRC2AIgEvC/WrPhETRpJVNz5GJSslmmSjVaABPwlciBxAIMlVSw8JCUD/uHcQVgYcBUD/GfgBOAgRhIn/N3SAOg8UUoc5GnkopDIfiZqFGSPaM2csg4N7HwaeVihAh5TgLbeAFhoRg/CaDgHRLRAVW0DeBwHFOBUnmzyKF2bVUwwNNsD/RC8cVRpVVYCAIJKrEgsHP5CrBAT2IxsKkq6rDBqAvlAjY7RQfjYtVX4vV7AzKRQgZUuAi3aSdIBVOCkPsOxVJQk+Rx4Rd3b/ERKKZSY8ijdGKxqOkiQTHqv/YRsUii09PtsBUbxAICkUdZeOFBWjcBMMPcOAMAQY',
    'base64',
  ),
);

const VP8_COEFF_BANDS = new Uint8Array([0, 1, 2, 3, 6, 4, 5, 6, 6, 6, 6, 6, 6, 6, 6, 7, 0]);
const VP8_KF_YMODE_TREE = new Int8Array([-10, 2, 4, 6, 0, -2, -3, -1]);
const VP8_KF_YMODE_PROB = new Uint8Array([145, 156, 163, 128]);
const VP8_KF_UV_MODE_TREE = new Int8Array([0, 2, -1, 4, -2, -3]);
const VP8_KF_UV_MODE_PROB = new Uint8Array([142, 114, 183]);
const VP8_BMODE_TREE = new Int8Array([
  0, 2, -1, 4, -2, 6, 8, 12, -3, 10, -4, -5, -6, 14, -7, 16, -8, -9,
]);
const VP8_COEFF_TREE = new Int8Array([
  0, 2, -1, 4, -2, 6, 8, 12, -3, 10, -4, -5, 14, 16, -6, -7, 18, 20, -8, -9, -10, -11,
]);
const VP8_CAT_PROBS: readonly Uint8Array[] = [
  new Uint8Array([159]),
  new Uint8Array([165, 145]),
  new Uint8Array([173, 148, 140]),
  new Uint8Array([176, 155, 140, 135]),
  new Uint8Array([180, 157, 141, 134, 130]),
  new Uint8Array([254, 254, 243, 230, 196, 177, 153, 140, 133, 130, 129]),
];

/** RFC 6386 §7.3 Boolean Entropy Decoder（VP8 Partition 0 および DCT トークンパーティション復号用）。 */
class Vp8BitReader {
  readonly bytes: Uint8Array;
  pos: number;
  readonly end: number;
  value = 0;
  range = 254;
  bits = -8;
  eof = false;

  constructor(bytes: Uint8Array, start: number, end: number) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  readBool(prob = 128): number {
    if (this.bits < 0) {
      if (this.pos < this.end) {
        this.value = ((this.value << 8) | (this.bytes[this.pos] ?? 0)) >>> 0;
        this.pos += 1;
        this.bits += 8;
      } else if (!this.eof) {
        this.value = (this.value << 8) >>> 0;
        this.bits += 8;
        this.eof = true;
      } else {
        this.bits = 0;
      }
    }
    const split = (this.range * prob) >>> 8;
    const shifted = this.value >>> this.bits;
    let bit = 0;
    if (shifted > split) {
      bit = 1;
      this.range -= split + 1;
      this.value -= (split + 1) << this.bits;
    } else {
      this.range = split;
    }
    const shift = Math.clz32(this.range + 1) - 24;
    this.range = ((this.range + 1) << shift) - 1;
    this.bits -= shift;
    return bit;
  }

  readLiteral(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i += 1) {
      v = (v << 1) | this.readBool(128);
    }
    return v;
  }

  readTree(tree: Int8Array, probs: Uint8Array, probBase = 0, startNode = 0): number {
    let i = startNode;
    while (true) {
      const prob = probs[probBase + (i >>> 1)] ?? 128;
      const next = tree[i + this.readBool(prob)] ?? 0;
      if (next <= 0) return -next;
      i = next;
    }
  }
}

function decodeVp8CoeffBlock(
  br: Vp8BitReader,
  coeffProbs: Uint8Array,
  blockType: number,
  firstCoeff: number,
  initialCtx: number,
): number {
  let ctx = initialCtx;
  let startNode = 0;
  let hasNonZero = 0;
  for (let c = firstCoeff; c < 16; c += 1) {
    const band = VP8_COEFF_BANDS[c] ?? 0;
    const probBase = ((blockType * 8 + band) * 3 + ctx) * 11;
    const token = br.readTree(VP8_COEFF_TREE, coeffProbs, probBase, startNode);
    if (token === 0) break;
    if (token === 1) {
      ctx = 0;
      startNode = 2;
      continue;
    }
    startNode = 0;
    hasNonZero = 1;
    if (token >= 6) {
      const cat = VP8_CAT_PROBS[token - 6];
      if (cat) {
        for (let b = 0; b < cat.length; b += 1) {
          br.readBool(cat[b] ?? 128);
        }
      }
    }
    br.readBool(128);
    ctx = token === 2 ? 1 : 2;
  }
  return hasNonZero;
}

/**
 * RFC 6386 に従って非可逆 VP8 キーフレームの非圧縮ヘッダー・寸法上限を確認した上で、
 * Partition 0（フレームヘッダー・係数確率更新・全マクロブロックの予測モード）および
 * 全 DCT パーティション（全マクロブロックの Y2/Y/U/V 係数トークン列）を最後までエントロピー復号し、
 * 圧縮本体の途中切断やデータ不足を確実に検出する。
 */
function verifyLossyVp8Payload(chunk: Uint8Array, budget: WebpDecodeBudget): DecodedDimensionsResult {
  if (chunk.byteLength < 12) return { ok: false, reason: 'corrupted_image' };
  const frameTag = (chunk[0] ?? 0) | ((chunk[1] ?? 0) << 8) | ((chunk[2] ?? 0) << 16);
  if ((frameTag & 1) !== 0) return { ok: false, reason: 'corrupted_image' };
  const version = (frameTag >>> 1) & 0x07;
  const showFrame = (frameTag >>> 4) & 0x01;
  const firstPartitionLen = frameTag >>> 5;
  if (version > 3 || showFrame !== 1) return { ok: false, reason: 'corrupted_image' };
  if (firstPartitionLen < 1 || 10 + firstPartitionLen >= chunk.byteLength) {
    return { ok: false, reason: 'corrupted_image' };
  }
  if (chunk[3] !== 0x9d || chunk[4] !== 0x01 || chunk[5] !== 0x2a) {
    return { ok: false, reason: 'corrupted_image' };
  }

  const width = readUint16LE(chunk, 6) & 0x3fff;
  const height = readUint16LE(chunk, 8) & 0x3fff;
  if (width < 1 || height < 1) return { ok: false, reason: 'corrupted_image' };
  const pixels = width * height;
  if (width > MAX_WEBP_SIDE || height > MAX_WEBP_SIDE || pixels > MAX_FRAME_PIXELS || pixels > budget.remainingPixels) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }
  budget.remainingPixels -= pixels;

  const bd0 = new Vp8BitReader(chunk, 10, 10 + firstPartitionLen);
  const colorSpace = bd0.readLiteral(1);
  bd0.readLiteral(1); // clamping_type
  if (colorSpace !== 0) return { ok: false, reason: 'corrupted_image' };

  let segEnabled = false;
  let updateSegMap = false;
  const segProbs = new Uint8Array([255, 255, 255]);
  if (bd0.readLiteral(1) === 1) {
    segEnabled = true;
    updateSegMap = bd0.readLiteral(1) === 1;
    const updateData = bd0.readLiteral(1);
    if (updateData === 1) {
      bd0.readLiteral(1);
      for (let i = 0; i < 4; i += 1) {
        if (bd0.readLiteral(1) === 1) bd0.readLiteral(8);
      }
      for (let i = 0; i < 4; i += 1) {
        if (bd0.readLiteral(1) === 1) bd0.readLiteral(7);
      }
    }
    if (updateSegMap) {
      for (let i = 0; i < 3; i += 1) {
        if (bd0.readLiteral(1) === 1) segProbs[i] = bd0.readLiteral(8);
      }
    }
  }

  bd0.readLiteral(1); // filter_type
  bd0.readLiteral(6); // loop_filter_level
  bd0.readLiteral(3); // sharpness_level
  if (bd0.readLiteral(1) === 1) {
    if (bd0.readLiteral(1) === 1) {
      for (let i = 0; i < 4; i += 1) {
        if (bd0.readLiteral(1) === 1) bd0.readLiteral(7);
      }
      for (let i = 0; i < 4; i += 1) {
        if (bd0.readLiteral(1) === 1) bd0.readLiteral(7);
      }
    }
  }

  const log2Partitions = bd0.readLiteral(2);
  const numDctPartitions = 1 << log2Partitions;
  bd0.readLiteral(7); // y_ac_qi
  for (let i = 0; i < 5; i += 1) {
    if (bd0.readLiteral(1) === 1) bd0.readLiteral(5);
  }
  bd0.readLiteral(1); // refresh_entropy_probs

  const coeffProbs = new Uint8Array(VP8_DEFAULT_COEFF_PROBS);
  for (let i = 0; i < 1056; i += 1) {
    if (bd0.readBool(VP8_COEFF_UPDATE_PROBS[i] ?? 255) === 1) {
      coeffProbs[i] = bd0.readLiteral(8);
    }
  }

  const mbNoSkipCoeff = bd0.readLiteral(1) === 1;
  const probSkipFalse = mbNoSkipCoeff ? bd0.readLiteral(8) : 0;
  if (bd0.eof) return { ok: false, reason: 'corrupted_image' };

  const tableOffset = 10 + firstPartitionLen;
  const tableBytes = 3 * (numDctPartitions - 1);
  if (tableOffset + tableBytes >= chunk.byteLength) {
    return { ok: false, reason: 'corrupted_image' };
  }
  const partReaders: Vp8BitReader[] = [];
  let dctOffset = tableOffset + tableBytes;
  for (let p = 0; p < numDctPartitions - 1; p += 1) {
    const o = tableOffset + p * 3;
    const partSize = (chunk[o] ?? 0) | ((chunk[o + 1] ?? 0) << 8) | ((chunk[o + 2] ?? 0) << 16);
    if (dctOffset + partSize > chunk.byteLength) {
      return { ok: false, reason: 'corrupted_image' };
    }
    partReaders.push(new Vp8BitReader(chunk, dctOffset, dctOffset + partSize));
    dctOffset += partSize;
  }
  if (chunk.byteLength - dctOffset < 1) {
    return { ok: false, reason: 'corrupted_image' };
  }
  partReaders.push(new Vp8BitReader(chunk, dctOffset, chunk.byteLength));

  const mbWidth = (width + 15) >>> 4;
  const mbHeight = (height + 15) >>> 4;
  const aboveBmode = new Uint8Array(mbWidth * 4);
  const aboveY2 = new Uint8Array(mbWidth);
  const aboveY = new Uint8Array(mbWidth * 4);
  const aboveU = new Uint8Array(mbWidth * 2);
  const aboveV = new Uint8Array(mbWidth * 2);
  const subBmodes = new Uint8Array(16);
  const leftBmode = new Uint8Array(4);
  const leftY = new Uint8Array(4);
  const leftU = new Uint8Array(2);
  const leftV = new Uint8Array(2);

  for (let mbRow = 0; mbRow < mbHeight; mbRow += 1) {
    leftBmode.fill(0);
    let leftY2 = 0;
    leftY.fill(0);
    leftU.fill(0);
    leftV.fill(0);
    const br = partReaders[mbRow & (numDctPartitions - 1)];
    if (!br) return { ok: false, reason: 'corrupted_image' };

    for (let mbCol = 0; mbCol < mbWidth; mbCol += 1) {
      if (segEnabled && updateSegMap) {
        if (bd0.readBool(segProbs[0] ?? 255) === 0) {
          bd0.readBool(segProbs[1] ?? 255);
        } else {
          bd0.readBool(segProbs[2] ?? 255);
        }
      }
      const skip = mbNoSkipCoeff ? bd0.readBool(probSkipFalse) === 1 : false;
      const stepCost = skip ? 1 : 25;
      if (budget.remainingSteps < stepCost) {
        return { ok: false, reason: 'image_limits_exceeded' };
      }
      budget.remainingSteps -= stepCost;

      const ymode = bd0.readTree(VP8_KF_YMODE_TREE, VP8_KF_YMODE_PROB);
      if (ymode === 10) {
        for (let y = 0; y < 4; y += 1) {
          let leftB = leftBmode[y] ?? 0;
          for (let x = 0; x < 4; x += 1) {
            const topB = (y === 0 ? aboveBmode[mbCol * 4 + x] : subBmodes[(y - 1) * 4 + x]) ?? 0;
            const bm = bd0.readTree(VP8_BMODE_TREE, VP8_KF_BMODE_PROBS, (topB * 10 + leftB) * 9);
            subBmodes[y * 4 + x] = bm;
            leftB = bm;
          }
          leftBmode[y] = leftB;
        }
        for (let x = 0; x < 4; x += 1) {
          aboveBmode[mbCol * 4 + x] = subBmodes[12 + x] ?? 0;
        }
      } else {
        for (let k = 0; k < 4; k += 1) {
          aboveBmode[mbCol * 4 + k] = ymode;
          leftBmode[k] = ymode;
        }
      }
      bd0.readTree(VP8_KF_UV_MODE_TREE, VP8_KF_UV_MODE_PROB);
      if (bd0.eof) return { ok: false, reason: 'corrupted_image' };

      if (skip) {
        if (ymode !== 10) {
          aboveY2[mbCol] = 0;
          leftY2 = 0;
        }
        for (let k = 0; k < 4; k += 1) {
          aboveY[mbCol * 4 + k] = 0;
          leftY[k] = 0;
        }
        for (let k = 0; k < 2; k += 1) {
          aboveU[mbCol * 2 + k] = 0;
          leftU[k] = 0;
          aboveV[mbCol * 2 + k] = 0;
          leftV[k] = 0;
        }
      } else {
        if (ymode !== 10) {
          const nz = decodeVp8CoeffBlock(br, coeffProbs, 1, 0, (aboveY2[mbCol] ?? 0) + leftY2);
          aboveY2[mbCol] = nz;
          leftY2 = nz;
        }
        const yType = ymode === 10 ? 3 : 0;
        const yFirst = ymode === 10 ? 0 : 1;
        for (let y = 0; y < 4; y += 1) {
          for (let x = 0; x < 4; x += 1) {
            const nz = decodeVp8CoeffBlock(
              br,
              coeffProbs,
              yType,
              yFirst,
              (aboveY[mbCol * 4 + x] ?? 0) + (leftY[y] ?? 0),
            );
            aboveY[mbCol * 4 + x] = nz;
            leftY[y] = nz;
          }
        }
        for (let y = 0; y < 2; y += 1) {
          for (let x = 0; x < 2; x += 1) {
            const nz = decodeVp8CoeffBlock(
              br,
              coeffProbs,
              2,
              0,
              (aboveU[mbCol * 2 + x] ?? 0) + (leftU[y] ?? 0),
            );
            aboveU[mbCol * 2 + x] = nz;
            leftU[y] = nz;
          }
        }
        for (let y = 0; y < 2; y += 1) {
          for (let x = 0; x < 2; x += 1) {
            const nz = decodeVp8CoeffBlock(
              br,
              coeffProbs,
              2,
              0,
              (aboveV[mbCol * 2 + x] ?? 0) + (leftV[y] ?? 0),
            );
            aboveV[mbCol * 2 + x] = nz;
            leftV[y] = nz;
          }
        }
      }
      if (br.eof) return { ok: false, reason: 'corrupted_image' };
    }
  }

  return { ok: true, width, height };
}

/**
 * WebP Extended Format の ALPH チャンク（非圧縮 C=0 の厳密バイト長、または C=1 のヘッダー無し VP8L 完全復号）を検証する。
 */
function verifyAlphPayload(
  chunk: Uint8Array,
  width: number,
  height: number,
  budget: WebpDecodeBudget,
): ImageIntegrityResult {
  if (chunk.byteLength < 2) return { ok: false, reason: 'corrupted_image' };
  const hdr = chunk[0] ?? 0;
  const reserved = (hdr >>> 6) & 0x03;
  const preprocessing = (hdr >>> 4) & 0x03;
  const compression = hdr & 0x03;
  if (reserved !== 0 || preprocessing > 1 || compression > 1) {
    return { ok: false, reason: 'corrupted_image' };
  }
  const pixels = width * height;
  if (compression === 0) {
    if (pixels > MAX_FRAME_PIXELS || pixels > budget.remainingPixels) {
      return { ok: false, reason: 'image_limits_exceeded' };
    }
    if (chunk.byteLength !== 1 + pixels) {
      return { ok: false, reason: 'corrupted_image' };
    }
    budget.remainingPixels -= pixels;
    return { ok: true };
  }
  return decodeVp8lBitstream(chunk, 1, width, height, budget);
}

function verifyAnmfPayload(
  chunk: Uint8Array,
  canvasW: number,
  canvasH: number,
  budget: WebpDecodeBudget,
): ImageIntegrityResult {
  if (chunk.byteLength < 24) return { ok: false, reason: 'corrupted_image' };
  if (budget.remainingFrames <= 0) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }
  budget.remainingFrames -= 1;

  const frameX = ((chunk[0] ?? 0) | ((chunk[1] ?? 0) << 8) | ((chunk[2] ?? 0) << 16)) * 2;
  const frameY = ((chunk[3] ?? 0) | ((chunk[4] ?? 0) << 8) | ((chunk[5] ?? 0) << 16)) * 2;
  const frameW = ((chunk[6] ?? 0) | ((chunk[7] ?? 0) << 8) | ((chunk[8] ?? 0) << 16)) + 1;
  const frameH = ((chunk[9] ?? 0) | ((chunk[10] ?? 0) << 8) | ((chunk[11] ?? 0) << 16)) + 1;
  if (frameW < 1 || frameH < 1 || frameX + frameW > canvasW || frameY + frameH > canvasH) {
    return { ok: false, reason: 'corrupted_image' };
  }
  if (frameW > MAX_WEBP_SIDE || frameH > MAX_WEBP_SIDE || frameW * frameH > MAX_FRAME_PIXELS) {
    return { ok: false, reason: 'image_limits_exceeded' };
  }

  let offset = 16;
  let sawFrameBitstream = false;
  let sawPendingAlph = false;
  while (offset + 8 <= chunk.byteLength) {
    const fourcc = asciiAt(chunk, offset, 4);
    const size = readUint32LE(chunk, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const hasPad = size % 2 === 1;
    const nextOffset = dataEnd + (hasPad ? 1 : 0);
    if (dataEnd > chunk.byteLength || nextOffset > chunk.byteLength) {
      return { ok: false, reason: 'corrupted_image' };
    }
    if (hasPad && (chunk[dataEnd] ?? 0) !== 0) {
      return { ok: false, reason: 'corrupted_image' };
    }
    const sub = chunk.subarray(dataStart, dataEnd);
    if (fourcc === 'VP8L') {
      if (sawFrameBitstream || sawPendingAlph) return { ok: false, reason: 'corrupted_image' };
      const decoded = decodeVp8lPayload(sub, budget);
      if (!decoded.ok) return { ok: false, reason: decoded.reason };
      if (decoded.width !== frameW || decoded.height !== frameH) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawFrameBitstream = true;
    } else if (fourcc === 'VP8 ') {
      if (sawFrameBitstream) return { ok: false, reason: 'corrupted_image' };
      const vp8Res = verifyLossyVp8Payload(sub, budget);
      if (!vp8Res.ok) return { ok: false, reason: vp8Res.reason };
      if (vp8Res.width !== frameW || vp8Res.height !== frameH) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawPendingAlph = false;
      sawFrameBitstream = true;
    } else if (fourcc === 'ALPH') {
      if (sawFrameBitstream || sawPendingAlph) return { ok: false, reason: 'corrupted_image' };
      const alphRes = verifyAlphPayload(sub, frameW, frameH, budget);
      if (!alphRes.ok) return alphRes;
      sawPendingAlph = true;
    } else {
      return { ok: false, reason: 'corrupted_image' };
    }
    offset = nextOffset;
  }

  if (!sawFrameBitstream || sawPendingAlph || offset !== chunk.byteLength) {
    return { ok: false, reason: 'corrupted_image' };
  }
  return { ok: true };
}

function verifyWebp(bytes: Uint8Array): ImageIntegrityResult {
  if (bytes.byteLength < 20) return { ok: false, reason: 'corrupted_image' };
  if (asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') {
    return { ok: false, reason: 'corrupted_image' };
  }
  const riffSize = readUint32LE(bytes, 4);
  if (riffSize + 8 !== bytes.byteLength) {
    return { ok: false, reason: 'corrupted_image' };
  }

  const budget = createWebpDecodeBudget();
  let offset = 12;
  let sawStillBitstream = false;
  let sawPendingAlph = false;
  let sawAnim = false;
  let sawAnmf = false;
  let sawVp8x = false;
  let vp8xFlags = 0;
  let canvasW = 0;
  let canvasH = 0;

  while (offset + 8 <= bytes.byteLength) {
    const fourcc = asciiAt(bytes, offset, 4);
    const chunkSize = readUint32LE(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    const hasPad = chunkSize % 2 === 1;
    const nextOffset = dataEnd + (hasPad ? 1 : 0);
    if (dataEnd > bytes.byteLength || nextOffset > bytes.byteLength) {
      return { ok: false, reason: 'corrupted_image' };
    }
    if (hasPad && (bytes[dataEnd] ?? 0) !== 0) {
      return { ok: false, reason: 'corrupted_image' };
    }
    const chunk = bytes.subarray(dataStart, dataEnd);

    if (fourcc === 'VP8X') {
      if (offset !== 12 || chunkSize !== 10 || sawVp8x) {
        return { ok: false, reason: 'corrupted_image' };
      }
      vp8xFlags = chunk[0] ?? 0;
      if ((vp8xFlags & 0xc1) !== 0 || chunk[1] !== 0 || chunk[2] !== 0 || chunk[3] !== 0) {
        return { ok: false, reason: 'corrupted_image' };
      }
      canvasW = ((chunk[4] ?? 0) | ((chunk[5] ?? 0) << 8) | ((chunk[6] ?? 0) << 16)) + 1;
      canvasH = ((chunk[7] ?? 0) | ((chunk[8] ?? 0) << 8) | ((chunk[9] ?? 0) << 16)) + 1;
      if (canvasW < 1 || canvasH < 1) {
        return { ok: false, reason: 'corrupted_image' };
      }
      if (canvasW > MAX_WEBP_SIDE || canvasH > MAX_WEBP_SIDE || canvasW * canvasH > MAX_FRAME_PIXELS) {
        return { ok: false, reason: 'image_limits_exceeded' };
      }
      sawVp8x = true;
    } else if (fourcc === 'VP8L') {
      if (sawStillBitstream || sawPendingAlph || sawAnmf || (sawVp8x && (vp8xFlags & 0x02) !== 0)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      const decoded = decodeVp8lPayload(chunk, budget);
      if (!decoded.ok) return { ok: false, reason: decoded.reason };
      if (sawVp8x && (decoded.width !== canvasW || decoded.height !== canvasH)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawStillBitstream = true;
    } else if (fourcc === 'VP8 ') {
      if (sawStillBitstream || sawAnmf || (sawVp8x && (vp8xFlags & 0x02) !== 0)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      const vp8Res = verifyLossyVp8Payload(chunk, budget);
      if (!vp8Res.ok) return { ok: false, reason: vp8Res.reason };
      if (sawVp8x && (vp8Res.width !== canvasW || vp8Res.height !== canvasH)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawPendingAlph = false;
      sawStillBitstream = true;
    } else if (fourcc === 'ALPH') {
      if (!sawVp8x || (vp8xFlags & 0x02) !== 0 || sawStillBitstream || sawAnmf || sawPendingAlph) {
        return { ok: false, reason: 'corrupted_image' };
      }
      const alphRes = verifyAlphPayload(chunk, canvasW, canvasH, budget);
      if (!alphRes.ok) return alphRes;
      sawPendingAlph = true;
    } else if (fourcc === 'ANIM') {
      if (!sawVp8x || (vp8xFlags & 0x02) === 0 || sawAnim || sawAnmf || chunkSize !== 6) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawAnim = true;
    } else if (fourcc === 'ANMF') {
      if (!sawVp8x || (vp8xFlags & 0x02) === 0 || !sawAnim || sawStillBitstream) {
        return { ok: false, reason: 'corrupted_image' };
      }
      const anmfRes = verifyAnmfPayload(chunk, canvasW, canvasH, budget);
      if (!anmfRes.ok) return anmfRes;
      sawAnmf = true;
    } else if (fourcc === 'ICCP' || fourcc === 'EXIF' || fourcc === 'XMP ') {
      if (!sawVp8x || chunkSize === 0) {
        return { ok: false, reason: 'corrupted_image' };
      }
    } else {
      return { ok: false, reason: 'corrupted_image' };
    }

    offset = nextOffset;
  }

  if ((!sawStillBitstream && !sawAnmf) || sawPendingAlph || offset !== bytes.byteLength) {
    return { ok: false, reason: 'corrupted_image' };
  }
  return { ok: true };
}

export function verifyImageIntegrity(bytes: Uint8Array, mimeType: string | null): ImageIntegrityResult {
  if (!mimeType || !mimeType.startsWith('image/')) {
    return { ok: true };
  }
  switch (mimeType) {
    case 'image/png':
      return verifyPng(bytes);
    case 'image/jpeg':
      return verifyJpeg(bytes);
    case 'image/gif':
      return verifyGif(bytes);
    case 'image/webp':
      return verifyWebp(bytes);
    default:
      // HEIC/HEIF など本体構造を検証できない形式は安全側で拒否する
      return { ok: false, reason: 'unsupported_image_format' };
  }
}

export interface VerifyImageIntegrityAsyncOptions {
  timeoutMs?: number;
  /** 単体・HTTP 試験でワーカー内長時間停滞と強制中断を検証するための待機ミリ秒。 */
  _simulateWorkerBlockMs?: number;
}

interface WorkerRequestMessage {
  id: number;
  bytes: Uint8Array;
  mimeType: string | null;
  simulateWorkerBlockMs?: number;
}

interface WorkerResponseMessage {
  id: number;
  result: ImageIntegrityResult;
}

if (
  !isMainThread
  && parentPort !== null
  && typeof workerData === 'object'
  && workerData !== null
  && (workerData as { clamavImageCheckWorker?: unknown }).clamavImageCheckWorker === true
) {
  parentPort.on('message', (msg: WorkerRequestMessage) => {
    let result: ImageIntegrityResult;
    try {
      if (typeof msg.simulateWorkerBlockMs === 'number' && msg.simulateWorkerBlockMs > 0) {
        const sab = new SharedArrayBuffer(4);
        Atomics.wait(new Int32Array(sab), 0, 0, msg.simulateWorkerBlockMs);
      }
      result = verifyImageIntegrity(msg.bytes, msg.mimeType);
    } catch {
      result = { ok: false, reason: 'image_limits_exceeded' };
    } finally {
      msg.bytes.fill(0);
    }
    parentPort?.postMessage({ id: msg.id, result } satisfies WorkerResponseMessage);
  });
}

const idleWorkers: Worker[] = [];
let nextWorkerJobId = 1;

function acquireImageCheckWorker(): Worker {
  const existing = idleWorkers.pop();
  if (existing) {
    existing.ref();
    return existing;
  }
  return new Worker(new URL(import.meta.url), {
    execArgv: [],
    workerData: { clamavImageCheckWorker: true },
    resourceLimits: WORKER_RESOURCE_LIMITS,
  });
}

function releaseImageCheckWorker(worker: Worker): void {
  if (idleWorkers.length < 1) {
    worker.unref();
    idleWorkers.push(worker);
    return;
  }
  void worker.terminate();
}

/**
 * HTTP イベントループを占有しないよう隔離した Worker スレッド＋メモリ上限＋強制中断期限付きで画像を検証する。
 * 期限超過またはワーカーのメモリ上限到達時は worker.terminate() で即時中断し image_limits_exceeded を返す。
 */
export async function verifyImageIntegrityAsync(
  bytes: Uint8Array,
  mimeType: string | null,
  options?: VerifyImageIntegrityAsyncOptions,
): Promise<ImageIntegrityResult> {
  if (!mimeType || !mimeType.startsWith('image/')) {
    return { ok: true };
  }
  if (
    mimeType !== 'image/png'
    && mimeType !== 'image/jpeg'
    && mimeType !== 'image/gif'
    && mimeType !== 'image/webp'
  ) {
    return { ok: false, reason: 'unsupported_image_format' };
  }

  const timeoutMs = Math.max(10, options?.timeoutMs ?? DEFAULT_IMAGE_CHECK_TIMEOUT_MS);
  const jobId = nextWorkerJobId;
  nextWorkerJobId += 1;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const worker = acquireImageCheckWorker();

  return new Promise<ImageIntegrityResult>((resolve) => {
    let settled = false;
    const cleanupListeners = () => {
      worker.off('message', onMessage);
      worker.off('error', onFailure);
      worker.off('exit', onExit);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      void worker.terminate();
      resolve({ ok: false, reason: 'image_limits_exceeded' });
    }, timeoutMs);

    const onMessage = (msg: WorkerResponseMessage) => {
      if (settled || msg.id !== jobId) return;
      settled = true;
      clearTimeout(timer);
      cleanupListeners();
      releaseImageCheckWorker(worker);
      resolve(msg.result);
    };
    const onFailure = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupListeners();
      void worker.terminate();
      resolve({ ok: false, reason: 'image_limits_exceeded' });
    };
    const onExit = () => {
      onFailure();
    };

    worker.on('message', onMessage);
    worker.once('error', onFailure);
    worker.once('exit', onExit);
    worker.postMessage(
      {
        id: jobId,
        bytes: copy,
        mimeType,
        ...(options?._simulateWorkerBlockMs ? { simulateWorkerBlockMs: options._simulateWorkerBlockMs } : {}),
      } satisfies WorkerRequestMessage,
      [copy.buffer],
    );
  });
}
