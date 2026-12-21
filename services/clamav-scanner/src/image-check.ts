import { inflateSync } from 'node:zlib';

/**
 * 画像形式の本体構造を末尾まで検証する。
 * ClamAV は壊れた画像でもウイルス未検出（OK）を返すため、
 * 本体が欠落・破損した画像や完全検証できない形式は clean にしない。
 */
export type ImageIntegrityResult =
  | { ok: true }
  | { ok: false; reason: 'corrupted_image' | 'unsupported_image_format' };

const MAX_INFLATED_PNG_BYTES = 64 * 1024 * 1024;
const MAX_GIF_PIXELS = 64 * 1024 * 1024;
const MAX_WEBP_PIXELS = 64 * 1024 * 1024;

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

function isValidPng(bytes: Uint8Array): boolean {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.byteLength < 33) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[i] !== sig[i]) return false;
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
    if (nextOffset > bytes.byteLength) return false;

    const storedCrc = readUint32BE(bytes, dataEnd);
    const computedCrc = crc32(bytes.subarray(offset + 4, dataEnd));
    if (storedCrc !== computedCrc) return false;

    if (chunkType === 'IHDR') {
      if (offset !== 8 || length !== 13) return false;
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
      bitDepth = bytes[dataStart + 8] ?? 0;
      colorType = bytes[dataStart + 9] ?? 255;
      const compression = bytes[dataStart + 10] ?? 255;
      const filter = bytes[dataStart + 11] ?? 255;
      interlace = bytes[dataStart + 12] ?? 255;
      if (width < 1 || height < 1 || width > 20000 || height > 20000) return false;
      if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) return false;
      if (pngSamplesPerPixel(colorType) === null || !isValidPngBitDepth(colorType, bitDepth)) return false;
      sawIhdr = true;
    } else if (chunkType === 'PLTE') {
      if (length === 0 || length % 3 !== 0) return false;
      sawPlte = true;
    } else if (chunkType === 'IDAT') {
      if (!sawIhdr) return false;
      if (length > 0) idatParts.push(bytes.subarray(dataStart, dataEnd));
    } else if (chunkType === 'IEND') {
      if (length !== 0 || nextOffset !== bytes.byteLength) return false;
      sawIend = true;
      break;
    }
    offset = nextOffset;
  }

  if (!sawIhdr || !sawIend || idatParts.length === 0) return false;
  if (colorType === 3 && !sawPlte) return false;

  const samples = pngSamplesPerPixel(colorType)!;
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatParts), { maxOutputLength: MAX_INFLATED_PNG_BYTES });
  } catch {
    return false;
  }
  if (interlace === 0) {
    const rowBytes = Math.ceil((width * samples * bitDepth) / 8);
    const expectedBytes = height * (1 + rowBytes);
    if (inflated.byteLength !== expectedBytes) return false;
  } else if (inflated.byteLength === 0) {
    return false;
  }
  return true;
}

function isValidJpeg(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 32) return false;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  if (bytes[bytes.byteLength - 2] !== 0xff || bytes[bytes.byteLength - 1] !== 0xd9) return false;

  let offset = 2;
  let sawDqt = false;
  let sawSof = false;
  let sofComponents = 0;
  let sawSos = false;

  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return false;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) return false;
    const marker = bytes[offset] ?? 0;
    offset += 1;

    if (marker === 0xd9) {
      return sawDqt && sawSof && sawSos && offset === bytes.byteLength;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.byteLength) return false;
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.byteLength) return false;

    if (marker === 0xdb) {
      if (segLen < 67) return false;
      sawDqt = true;
    } else if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segLen < 8) return false;
      const precision = bytes[offset + 2] ?? 0;
      const height = readUint16BE(bytes, offset + 3);
      const width = readUint16BE(bytes, offset + 5);
      const components = bytes[offset + 7] ?? 0;
      if ((precision !== 8 && precision !== 12) || width < 1 || height < 1) return false;
      if (components !== 1 && components !== 3 && components !== 4) return false;
      if (segLen !== 8 + components * 3) return false;
      sofComponents = components;
      sawSof = true;
    } else if (marker === 0xda) {
      if (!sawSof) return false;
      const scanComponents = bytes[offset + 2] ?? 0;
      if (scanComponents < 1 || scanComponents > sofComponents) return false;
      if (segLen !== 6 + scanComponents * 2) return false;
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
        if (ffEnd >= bytes.byteLength) return false;
        const nextByte = bytes[ffEnd] ?? 0;
        if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
          offset = ffEnd + 1;
          continue;
        }
        // 実マーカーに到達（少なくとも 1 バイト以上の符号化本体が必要）
        if (offset === scanStart) return false;
        sawSos = true;
        foundNextMarker = true;
        break;
      }
      if (!foundNextMarker) return false;
      continue;
    }

    offset += segLen;
  }

  return false;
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

function isValidGif(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 26) return false;
  const header = asciiAt(bytes, 0, 6);
  if (header !== 'GIF87a' && header !== 'GIF89a') return false;

  const width = readUint16LE(bytes, 6);
  const height = readUint16LE(bytes, 8);
  const lsdPacked = bytes[10] ?? 0;
  if (width < 1 || height < 1 || width > 20000 || height > 20000) return false;

  let offset = 13;
  if ((lsdPacked & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((lsdPacked & 0x07) + 1));
    if (offset + gctSize > bytes.byteLength) return false;
    offset += gctSize;
  }

  let sawImageFrame = false;
  while (offset < bytes.byteLength) {
    const introducer = bytes[offset] ?? 0;
    offset += 1;

    if (introducer === 0x3b) {
      return sawImageFrame && offset === bytes.byteLength;
    }
    if (introducer === 0x21) {
      // Extension block: 1 バイトのラベル + サブブロック列
      if (offset >= bytes.byteLength) return false;
      offset += 1;
      const skipped = readGifSubBlocks(bytes, offset, false);
      if (!skipped) return false;
      offset = skipped.nextOffset;
      continue;
    }
    if (introducer === 0x2c) {
      // Image Descriptor (9 bytes) + 任意の Local Color Table + LZW 本体
      if (offset + 9 > bytes.byteLength) return false;
      const imgWidth = readUint16LE(bytes, offset + 4);
      const imgHeight = readUint16LE(bytes, offset + 6);
      const imgPacked = bytes[offset + 8] ?? 0;
      if (imgWidth < 1 || imgHeight < 1 || imgWidth > 20000 || imgHeight > 20000) return false;
      const expectedPixels = imgWidth * imgHeight;
      if (expectedPixels > MAX_GIF_PIXELS) return false;
      offset += 9;
      if ((imgPacked & 0x80) !== 0) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        if (offset + lctSize > bytes.byteLength) return false;
        offset += lctSize;
      }
      if (offset >= bytes.byteLength) return false;
      const lzwMinCodeSize = bytes[offset] ?? 0;
      if (lzwMinCodeSize < 2 || lzwMinCodeSize > 8) return false;
      offset += 1;
      const lzwBlocks = readGifSubBlocks(bytes, offset, true);
      if (!lzwBlocks || lzwBlocks.payloadBytes < 1) return false;
      if (!decodeGifLzw(lzwBlocks.payload, lzwMinCodeSize, expectedPixels)) return false;
      offset = lzwBlocks.nextOffset;
      sawImageFrame = true;
      continue;
    }
    return false;
  }

  return false;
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
  | { kind: 'multi'; left: Int32Array; right: Int32Array; sym: Int32Array };

function buildVp8lCanonicalTree(codeLengths: Int32Array, maxBits: number): Vp8lHuffmanTree | null {
  const counts = new Int32Array(maxBits + 1);
  let nonZero = 0;
  let singleSym = -1;
  for (let s = 0; s < codeLengths.length; s += 1) {
    const len = codeLengths[s] ?? 0;
    if (len < 0 || len > maxBits) return null;
    if (len > 0) {
      counts[len] = (counts[len] ?? 0) + 1;
      nonZero += 1;
      singleSym = s;
    }
  }
  if (nonZero === 0) return null;
  if (nonZero === 1) {
    return { kind: 'single', symbol: singleSym };
  }

  let space = 1 << maxBits;
  for (let bits = 1; bits <= maxBits; bits += 1) {
    space -= (counts[bits] ?? 0) * (1 << (maxBits - bits));
    if (space < 0) return null;
  }
  if (space !== 0) return null;

  const nextCode = new Int32Array(maxBits + 1);
  let code = 0;
  for (let bits = 1; bits <= maxBits; bits += 1) {
    code = (code + (counts[bits - 1] ?? 0)) << 1;
    nextCode[bits] = code;
  }

  const leftList: number[] = [-1];
  const rightList: number[] = [-1];
  const symList: number[] = [-1];
  for (let s = 0; s < codeLengths.length; s += 1) {
    const len = codeLengths[s] ?? 0;
    if (len === 0) continue;
    const c = nextCode[len] ?? 0;
    nextCode[len] = c + 1;
    let node = 0;
    for (let b = len - 1; b >= 0; b -= 1) {
      const bit = (c >>> b) & 1;
      let next = bit === 0 ? (leftList[node] ?? -1) : (rightList[node] ?? -1);
      if (next === -1) {
        next = leftList.length;
        leftList.push(-1);
        rightList.push(-1);
        symList.push(-1);
        if (bit === 0) leftList[node] = next;
        else rightList[node] = next;
      }
      node = next;
    }
    if ((symList[node] ?? -1) !== -1) return null;
    symList[node] = s;
  }

  return {
    kind: 'multi',
    left: Int32Array.from(leftList),
    right: Int32Array.from(rightList),
    sym: Int32Array.from(symList),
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

function readVp8lPrefixCode(br: Vp8lBitReader, alphabetSize: number): Vp8lHuffmanTree | null {
  const simple = br.readBits(1);
  if (br.failed) return null;
  if (simple === 1) {
    const numSymbols = br.readBits(1) + 1;
    const isFirst8Bits = br.readBits(1);
    const s0 = br.readBits(isFirst8Bits === 1 ? 8 : 1);
    if (br.failed || s0 >= alphabetSize) return null;
    if (numSymbols === 1) return { kind: 'single', symbol: s0 };
    const s1 = br.readBits(8);
    if (br.failed || s1 >= alphabetSize || s1 === s0) return null;
    return {
      kind: 'multi',
      left: Int32Array.from([1, -1, -1]),
      right: Int32Array.from([2, -1, -1]),
      sym: Int32Array.from([-1, s0, s1]),
    };
  }

  const numCodeLengths = br.readBits(4) + 4;
  if (br.failed) return null;
  const clLengths = new Int32Array(19);
  for (let i = 0; i < numCodeLengths; i += 1) {
    const target = VP8L_CODE_LENGTH_CODE_ORDER[i];
    if (target === undefined) return null;
    clLengths[target] = br.readBits(3);
  }
  if (br.failed) return null;
  const clTree = buildVp8lCanonicalTree(clLengths, 7);
  if (!clTree) return null;

  let maxSymbol = alphabetSize;
  if (br.readBits(1) === 1) {
    const lengthNbits = 2 + 2 * br.readBits(3);
    maxSymbol = 2 + br.readBits(lengthNbits);
    if (br.failed || maxSymbol > alphabetSize) return null;
  }
  if (br.failed) return null;

  const codeLengths = new Int32Array(alphabetSize);
  let symbol = 0;
  let prevCodeLen = 8;
  let remaining = maxSymbol;
  while (symbol < alphabetSize && remaining > 0) {
    remaining -= 1;
    const codeLen = decodeVp8lSymbol(clTree, br);
    if (br.failed || codeLen < 0) return null;
    if (codeLen < 16) {
      codeLengths[symbol] = codeLen;
      symbol += 1;
      if (codeLen !== 0) prevCodeLen = codeLen;
    } else if (codeLen === 16) {
      const repeat = 3 + br.readBits(2);
      if (br.failed || symbol + repeat > alphabetSize) return null;
      for (let k = 0; k < repeat; k += 1) {
        codeLengths[symbol] = prevCodeLen;
        symbol += 1;
      }
    } else {
      const repeat = codeLen === 17 ? (3 + br.readBits(3)) : (11 + br.readBits(7));
      if (br.failed || symbol + repeat > alphabetSize) return null;
      symbol += repeat;
    }
  }
  return buildVp8lCanonicalTree(codeLengths, 15);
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

function decodeVp8lEntropyImage(
  br: Vp8lBitReader,
  xsize: number,
  ysize: number,
  isLevel0: boolean,
  collectPixels: boolean,
): Uint32Array | null {
  if (xsize < 1 || ysize < 1) return null;
  const totalPixels = xsize * ysize;
  if (!Number.isSafeInteger(totalPixels) || totalPixels > MAX_WEBP_PIXELS) return null;

  const useColorCache = br.readBits(1);
  if (br.failed) return null;
  let cacheBits = 0;
  let cacheSize = 0;
  if (useColorCache === 1) {
    cacheBits = br.readBits(4);
    if (br.failed || cacheBits < 1 || cacheBits > 11) return null;
    cacheSize = 1 << cacheBits;
  }

  let numGroups = 1;
  let prefixBits = 0;
  let metaXsize = 0;
  let metaGroups: Uint16Array | null = null;
  if (isLevel0) {
    const useMetaPrefix = br.readBits(1);
    if (br.failed) return null;
    if (useMetaPrefix === 1) {
      prefixBits = br.readBits(3) + 2;
      if (br.failed) return null;
      metaXsize = vp8lSubsampleSize(xsize, prefixBits);
      const metaYsize = vp8lSubsampleSize(ysize, prefixBits);
      const metaPixels = decodeVp8lEntropyImage(br, metaXsize, metaYsize, false, true);
      if (!metaPixels) return null;
      metaGroups = new Uint16Array(metaPixels.length);
      let maxGroup = 0;
      for (let i = 0; i < metaPixels.length; i += 1) {
        const group = ((metaPixels[i] ?? 0) >>> 8) & 0xffff;
        metaGroups[i] = group;
        if (group > maxGroup) maxGroup = group;
      }
      numGroups = maxGroup + 1;
      if (numGroups > 16384) return null;
    }
  }

  const alphabets = [256 + 24 + cacheSize, 256, 256, 256, 40] as const;
  const groups: Array<readonly [Vp8lHuffmanTree, Vp8lHuffmanTree, Vp8lHuffmanTree, Vp8lHuffmanTree, Vp8lHuffmanTree]> = [];
  for (let g = 0; g < numGroups; g += 1) {
    const t0 = readVp8lPrefixCode(br, alphabets[0]);
    const t1 = readVp8lPrefixCode(br, alphabets[1]);
    const t2 = readVp8lPrefixCode(br, alphabets[2]);
    const t3 = readVp8lPrefixCode(br, alphabets[3]);
    const t4 = readVp8lPrefixCode(br, alphabets[4]);
    if (!t0 || !t1 || !t2 || !t3 || !t4) return null;
    groups.push([t0, t1, t2, t3, t4]);
  }

  const pixels = collectPixels ? new Uint32Array(totalPixels) : null;
  const cache = collectPixels && cacheSize > 0 ? new Uint32Array(cacheSize) : null;
  let pos = 0;
  while (pos < totalPixels) {
    let groupIdx = 0;
    if (metaGroups) {
      const x = pos % xsize;
      const y = (pos - x) / xsize;
      groupIdx = metaGroups[(y >>> prefixBits) * metaXsize + (x >>> prefixBits)] ?? 0;
    }
    const trees = groups[groupIdx];
    if (!trees) return null;

    const green = decodeVp8lSymbol(trees[0], br);
    if (br.failed || green < 0) return null;
    if (green < 256) {
      const red = decodeVp8lSymbol(trees[1], br);
      const blue = decodeVp8lSymbol(trees[2], br);
      const alpha = decodeVp8lSymbol(trees[3], br);
      if (br.failed || red < 0 || blue < 0 || alpha < 0) return null;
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
      if (br.failed || distSym < 0) return null;
      const planeCode = readVp8lPrefixExtra(distSym, br);
      if (br.failed) return null;
      let dist: number;
      if (planeCode > 120) {
        dist = planeCode - 120;
      } else {
        const pair = VP8L_DISTANCE_MAP[planeCode - 1];
        if (!pair) return null;
        dist = pair[1] * xsize + pair[0];
        if (dist < 1) dist = 1;
      }
      if (dist < 1 || dist > pos || pos + length > totalPixels) return null;
      if (pixels) {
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
      if (green - 280 >= cacheSize) return null;
      if (pixels && cache) {
        pixels[pos] = cache[green - 280] ?? 0;
      }
      pos += 1;
    }
  }

  return pixels ?? new Uint32Array(0);
}

/**
 * RFC 9649（WebP Lossless）に従って変換画像・ハフマン符号表・LZ77 後方参照・色キャッシュを
 * 最終画素まで復号し、途中欠損・不正符号・範囲外参照・末尾ゴミを含む VP8L を拒否する。
 */
function decodeVp8lPayload(chunk: Uint8Array): { width: number; height: number } | null {
  if (chunk.byteLength < 6) return null;
  if (chunk[0] !== 0x2f) return null;
  const bits = readUint32LE(chunk, 1);
  const width = (bits & 0x3fff) + 1;
  const height = ((bits >>> 14) & 0x3fff) + 1;
  const version = (bits >>> 29) & 0x07;
  if (version !== 0 || width < 1 || height < 1 || width * height > MAX_WEBP_PIXELS) {
    return null;
  }

  const br = new Vp8lBitReader(chunk, 5);
  let transformedWidth = width;
  let seenTransforms = 0;
  while (br.readBits(1) === 1) {
    if (br.failed) return null;
    const transformType = br.readBits(2);
    if (br.failed || (seenTransforms & (1 << transformType)) !== 0) return null;
    seenTransforms |= 1 << transformType;

    if (transformType === 0 || transformType === 1) {
      const sizeBits = br.readBits(3) + 2;
      if (br.failed) return null;
      const subW = vp8lSubsampleSize(transformedWidth, sizeBits);
      const subH = vp8lSubsampleSize(height, sizeBits);
      if (!decodeVp8lEntropyImage(br, subW, subH, false, false)) return null;
    } else if (transformType === 3) {
      const colorTableSize = br.readBits(8) + 1;
      if (br.failed) return null;
      if (!decodeVp8lEntropyImage(br, colorTableSize, 1, false, false)) return null;
      const widthBits = colorTableSize <= 2 ? 3 : colorTableSize <= 4 ? 2 : colorTableSize <= 16 ? 1 : 0;
      if (widthBits > 0) {
        transformedWidth = vp8lSubsampleSize(transformedWidth, widthBits);
      }
    }
  }
  if (br.failed) return null;

  if (!decodeVp8lEntropyImage(br, transformedWidth, height, true, false)) {
    return null;
  }

  const consumedBytes = Math.ceil(br.bitPos / 8);
  const trailingBytes = chunk.byteLength - consumedBytes;
  if (trailingBytes < 0 || trailingBytes > 1) return null;
  if (trailingBytes === 1 && (chunk[consumedBytes] ?? 0) !== 0) return null;
  const remBits = br.bitPos & 7;
  if (remBits !== 0 && ((chunk[consumedBytes - 1] ?? 0) >>> remBits) !== 0) {
    return null;
  }

  return { width, height };
}

function hasWellFormedVp8Header(chunk: Uint8Array): { width: number; height: number } | null {
  if (chunk.byteLength < 10) return null;
  const frameTag = (chunk[0] ?? 0) | ((chunk[1] ?? 0) << 8) | ((chunk[2] ?? 0) << 16);
  // keyframe (bit 0 == 0) かつ先頭パーティションサイズが収まっていること
  if ((frameTag & 1) !== 0) return null;
  const firstPartitionLen = frameTag >>> 5;
  if (firstPartitionLen < 1 || 10 + firstPartitionLen > chunk.byteLength) return null;
  if (chunk[3] !== 0x9d || chunk[4] !== 0x01 || chunk[5] !== 0x2a) return null;
  const width = readUint16LE(chunk, 6) & 0x3fff;
  const height = readUint16LE(chunk, 8) & 0x3fff;
  if (width < 1 || height < 1 || width * height > MAX_WEBP_PIXELS) return null;
  return { width, height };
}

function verifyAnmfPayload(chunk: Uint8Array, canvasW: number, canvasH: number): ImageIntegrityResult {
  if (chunk.byteLength < 24) return { ok: false, reason: 'corrupted_image' };
  const frameX = ((chunk[0] ?? 0) | ((chunk[1] ?? 0) << 8) | ((chunk[2] ?? 0) << 16)) * 2;
  const frameY = ((chunk[3] ?? 0) | ((chunk[4] ?? 0) << 8) | ((chunk[5] ?? 0) << 16)) * 2;
  const frameW = ((chunk[6] ?? 0) | ((chunk[7] ?? 0) << 8) | ((chunk[8] ?? 0) << 16)) + 1;
  const frameH = ((chunk[9] ?? 0) | ((chunk[10] ?? 0) << 8) | ((chunk[11] ?? 0) << 16)) + 1;
  if (frameW < 1 || frameH < 1 || frameX + frameW > canvasW || frameY + frameH > canvasH) {
    return { ok: false, reason: 'corrupted_image' };
  }

  let offset = 16;
  let sawFrameBitstream = false;
  let sawUnsupportedLossyOrAlpha = false;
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
      if (sawFrameBitstream) return { ok: false, reason: 'corrupted_image' };
      const decoded = decodeVp8lPayload(sub);
      if (!decoded || decoded.width !== frameW || decoded.height !== frameH) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawFrameBitstream = true;
    } else if (fourcc === 'VP8 ') {
      if (sawFrameBitstream) return { ok: false, reason: 'corrupted_image' };
      const hdr = hasWellFormedVp8Header(sub);
      if (!hdr || hdr.width !== frameW || hdr.height !== frameH) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawFrameBitstream = true;
      sawUnsupportedLossyOrAlpha = true;
    } else if (fourcc === 'ALPH') {
      if (sub.byteLength < 2) return { ok: false, reason: 'corrupted_image' };
      sawUnsupportedLossyOrAlpha = true;
    } else {
      return { ok: false, reason: 'corrupted_image' };
    }
    offset = nextOffset;
  }

  if (!sawFrameBitstream || offset !== chunk.byteLength) {
    return { ok: false, reason: 'corrupted_image' };
  }
  if (sawUnsupportedLossyOrAlpha) {
    return { ok: false, reason: 'unsupported_image_format' };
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

  let offset = 12;
  let sawStillBitstream = false;
  let sawAnmf = false;
  let sawVp8x = false;
  let vp8xFlags = 0;
  let canvasW = 0;
  let canvasH = 0;
  let sawUnsupportedLossyOrAlpha = false;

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
      if (canvasW < 1 || canvasH < 1 || canvasW * canvasH > MAX_WEBP_PIXELS) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawVp8x = true;
    } else if (fourcc === 'VP8L') {
      if (sawStillBitstream || sawAnmf || (sawVp8x && (vp8xFlags & 0x02) !== 0)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      const decoded = decodeVp8lPayload(chunk);
      if (!decoded) return { ok: false, reason: 'corrupted_image' };
      if (sawVp8x && (decoded.width !== canvasW || decoded.height !== canvasH)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawStillBitstream = true;
    } else if (fourcc === 'VP8 ') {
      if (sawStillBitstream || sawAnmf || (sawVp8x && (vp8xFlags & 0x02) !== 0)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      const hdr = hasWellFormedVp8Header(chunk);
      if (!hdr) return { ok: false, reason: 'corrupted_image' };
      if (sawVp8x && (hdr.width !== canvasW || hdr.height !== canvasH)) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawStillBitstream = true;
      // 非可逆 VP8 の算術符号化 DCT 本体は標準ライブラリのみで末尾まで完全復号できないため安全側で拒否する
      sawUnsupportedLossyOrAlpha = true;
    } else if (fourcc === 'ALPH') {
      if (!sawVp8x || sawStillBitstream || sawAnmf || chunk.byteLength < 2) {
        return { ok: false, reason: 'corrupted_image' };
      }
      sawUnsupportedLossyOrAlpha = true;
    } else if (fourcc === 'ANIM') {
      if (!sawVp8x || (vp8xFlags & 0x02) === 0 || chunkSize !== 6) {
        return { ok: false, reason: 'corrupted_image' };
      }
    } else if (fourcc === 'ANMF') {
      if (!sawVp8x || (vp8xFlags & 0x02) === 0 || sawStillBitstream) {
        return { ok: false, reason: 'corrupted_image' };
      }
      const anmfRes = verifyAnmfPayload(chunk, canvasW, canvasH);
      if (!anmfRes.ok) {
        if (anmfRes.reason === 'corrupted_image') return anmfRes;
        sawUnsupportedLossyOrAlpha = true;
      }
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

  if ((!sawStillBitstream && !sawAnmf) || offset !== bytes.byteLength) {
    return { ok: false, reason: 'corrupted_image' };
  }
  if (sawUnsupportedLossyOrAlpha) {
    return { ok: false, reason: 'unsupported_image_format' };
  }
  return { ok: true };
}

export function verifyImageIntegrity(bytes: Uint8Array, mimeType: string | null): ImageIntegrityResult {
  if (!mimeType || !mimeType.startsWith('image/')) {
    return { ok: true };
  }
  switch (mimeType) {
    case 'image/png':
      return isValidPng(bytes) ? { ok: true } : { ok: false, reason: 'corrupted_image' };
    case 'image/jpeg':
      return isValidJpeg(bytes) ? { ok: true } : { ok: false, reason: 'corrupted_image' };
    case 'image/gif':
      return isValidGif(bytes) ? { ok: true } : { ok: false, reason: 'corrupted_image' };
    case 'image/webp':
      return verifyWebp(bytes);
    default:
      // HEIC/HEIF など本体を末尾まで完全検証できない形式は安全側で拒否する
      return { ok: false, reason: 'unsupported_image_format' };
  }
}
