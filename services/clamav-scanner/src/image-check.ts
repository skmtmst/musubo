/**
 * 画像形式の基本構造（先頭署名・寸法・終端マーカー等）を検査する。
 * ClamAV は壊れた画像に対してウイルス未検出（OK）を返すため、
 * 検査対象が画像 MIME の場合は構造破損を clean にしない。
 */
export type ImageIntegrityResult =
  | { ok: true }
  | { ok: false; reason: 'corrupted_image' };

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

function isValidPng(bytes: Uint8Array): boolean {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.byteLength < 33) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[i] !== sig[i]) return false;
  }
  let offset = 8;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;
  while (offset + 12 <= bytes.byteLength) {
    const length = readUint32BE(bytes, offset);
    const chunkType = asciiAt(bytes, offset + 4, 4);
    const nextOffset = offset + 12 + length;
    if (nextOffset > bytes.byteLength) return false;
    if (chunkType === 'IHDR') {
      if (offset !== 8 || length !== 13) return false;
      const width = readUint32BE(bytes, offset + 8);
      const height = readUint32BE(bytes, offset + 12);
      if (width < 1 || height < 1) return false;
      sawIhdr = true;
    } else if (chunkType === 'IDAT') {
      sawIdat = true;
    } else if (chunkType === 'IEND') {
      if (length !== 0) return false;
      sawIend = true;
      return sawIhdr && sawIdat && nextOffset === bytes.byteLength;
    }
    offset = nextOffset;
  }
  return sawIhdr && sawIdat && sawIend;
}

function isValidJpeg(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16) return false;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  if (bytes[bytes.byteLength - 2] !== 0xff || bytes[bytes.byteLength - 1] !== 0xd9) return false;

  let offset = 2;
  let sawSof = false;
  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return false;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) return false;
    const marker = bytes[offset] ?? 0;
    offset += 1;
    if (marker === 0xd9) {
      return sawSof && offset === bytes.byteLength;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.byteLength) return false;
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.byteLength) return false;
    if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segLen < 7) return false;
      const height = readUint16BE(bytes, offset + 3);
      const width = readUint16BE(bytes, offset + 5);
      if (width < 1 || height < 1) return false;
      sawSof = true;
    }
    offset += segLen;
    if (marker === 0xda) {
      // SOS（圧縮データ本体）から末尾 EOI まで到達していれば構造完了とみなす
      return sawSof;
    }
  }
  return sawSof;
}

function isValidGif(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 14) return false;
  const header = asciiAt(bytes, 0, 6);
  if (header !== 'GIF87a' && header !== 'GIF89a') return false;
  const width = readUint16LE(bytes, 6);
  const height = readUint16LE(bytes, 8);
  if (width < 1 || height < 1) return false;
  return bytes[bytes.byteLength - 1] === 0x3b;
}

function isValidWebp(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16) return false;
  if (asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') return false;
  const riffSize = readUint32LE(bytes, 4);
  return riffSize + 8 === bytes.byteLength;
}

function isValidHeif(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16) return false;
  const boxSize = readUint32BE(bytes, 0);
  if (boxSize < 16 || boxSize > bytes.byteLength) return false;
  if (asciiAt(bytes, 4, 4) !== 'ftyp') return false;
  const brand = asciiAt(bytes, 8, 4);
  return ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'].includes(brand);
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
    case 'image/heic':
    case 'image/heif':
      return isValidHeif(bytes) ? { ok: true } : { ok: false, reason: 'corrupted_image' };
    default:
      return { ok: false, reason: 'corrupted_image' };
  }
}
