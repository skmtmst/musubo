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

function isValidVp8Payload(chunk: Uint8Array): boolean {
  if (chunk.byteLength < 10) return false;
  const frameTag = (chunk[0] ?? 0) | ((chunk[1] ?? 0) << 8) | ((chunk[2] ?? 0) << 16);
  // keyframe (bit 0 == 0) かつ先頭パーティションサイズが収まっていること
  if ((frameTag & 1) !== 0) return false;
  const firstPartitionLen = frameTag >>> 5;
  if (firstPartitionLen < 1 || 10 + firstPartitionLen > chunk.byteLength) return false;
  if (chunk[3] !== 0x9d || chunk[4] !== 0x01 || chunk[5] !== 0x2a) return false;
  const width = readUint16LE(chunk, 6) & 0x3fff;
  const height = readUint16LE(chunk, 8) & 0x3fff;
  return width >= 1 && height >= 1;
}

function isValidVp8lPayload(chunk: Uint8Array): boolean {
  if (chunk.byteLength < 6) return false;
  if (chunk[0] !== 0x2f) return false;
  const bits = readUint32LE(chunk, 1);
  const width = (bits & 0x3fff) + 1;
  const height = ((bits >>> 14) & 0x3fff) + 1;
  const version = (bits >>> 29) & 0x07;
  return version === 0 && width >= 1 && height >= 1;
}

function isValidAnmfPayload(chunk: Uint8Array): boolean {
  if (chunk.byteLength < 24) return false;
  let offset = 16;
  let sawFrameBitstream = false;
  while (offset + 8 <= chunk.byteLength) {
    const fourcc = asciiAt(chunk, offset, 4);
    const size = readUint32LE(chunk, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const nextOffset = dataEnd + (size % 2);
    if (dataEnd > chunk.byteLength || nextOffset > chunk.byteLength) return false;
    const sub = chunk.subarray(dataStart, dataEnd);
    if (fourcc === 'VP8 ' && isValidVp8Payload(sub)) sawFrameBitstream = true;
    else if (fourcc === 'VP8L' && isValidVp8lPayload(sub)) sawFrameBitstream = true;
    offset = nextOffset;
  }
  return sawFrameBitstream && offset === chunk.byteLength;
}

function isValidWebp(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 20) return false;
  if (asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') return false;
  const riffSize = readUint32LE(bytes, 4);
  if (riffSize + 8 !== bytes.byteLength) return false;

  let offset = 12;
  let sawImageBitstream = false;
  let sawVp8x = false;

  while (offset + 8 <= bytes.byteLength) {
    const fourcc = asciiAt(bytes, offset, 4);
    const chunkSize = readUint32LE(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    const nextOffset = dataEnd + (chunkSize % 2);
    if (dataEnd > bytes.byteLength || nextOffset > bytes.byteLength) return false;
    const chunk = bytes.subarray(dataStart, dataEnd);

    if (fourcc === 'VP8 ') {
      if (!isValidVp8Payload(chunk)) return false;
      sawImageBitstream = true;
    } else if (fourcc === 'VP8L') {
      if (!isValidVp8lPayload(chunk)) return false;
      sawImageBitstream = true;
    } else if (fourcc === 'VP8X') {
      if (chunkSize !== 10 || sawVp8x) return false;
      const canvasW = ((chunk[4] ?? 0) | ((chunk[5] ?? 0) << 8) | ((chunk[6] ?? 0) << 16)) + 1;
      const canvasH = ((chunk[7] ?? 0) | ((chunk[8] ?? 0) << 8) | ((chunk[9] ?? 0) << 16)) + 1;
      if (canvasW < 1 || canvasH < 1) return false;
      sawVp8x = true;
    } else if (fourcc === 'ANMF') {
      if (!sawVp8x || !isValidAnmfPayload(chunk)) return false;
      sawImageBitstream = true;
    }
    offset = nextOffset;
  }

  return sawImageBitstream && offset === bytes.byteLength;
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
      return isValidWebp(bytes) ? { ok: true } : { ok: false, reason: 'corrupted_image' };
    default:
      // HEIC/HEIF など本体を末尾まで完全検証できない形式は安全側で拒否する
      return { ok: false, reason: 'unsupported_image_format' };
  }
}
