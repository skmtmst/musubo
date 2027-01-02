import { deflateSync, inflateSync } from 'node:zlib';

// 8x8 RGB グラデーション画像の有効な Baseline JPEG（FF 00 バイトスタッフィングを含む）。
export const SAMPLE_BASELINE_JPEG = new Uint8Array(
  Buffer.from(
    'ffd8ffe000104a46494600010100000100010000'
    + 'ffdb0043000201010101010201010102020202020403020202020504040304060506060605060606070908060709070606080b08090a0a0a0a0a06080b0c0b0a0c090a0a0a'
    + 'ffdb004301020202020202050303050a0706070a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a'
    + 'ffc00011080008000803011100021101031101'
    + 'ffc4001f0000010501010101010100000000000000000102030405060708090a0b'
    + 'ffc400b5100002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa'
    + 'ffc4001f0100030101010101010101010000000000000102030405060708090a0b'
    + 'ffc400b51100020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa'
    + 'ffda000c03010002110311003f00f3ff00d8bffe0911ff001e9ff14bff0077fe58d193e71b6a1f479fa437f07f7ddba9ffd9',
    'hex',
  ),
);

// 16x8 RGB 画像の DRI + RST0 リスタートマーカー入り Baseline JPEG。
export const SAMPLE_RESTART_JPEG = new Uint8Array(
  Buffer.from(
    'ffd8ffe000104a46494600010100000100010000'
    + 'ffdb004300030202020202030202020303030304060404040404080606050609080a0a090809090a0c0f0c0a0b0e0b09090d110d0e0f101011100a0c12131210130f101010'
    + 'ffdb00430103030304030408040408100b090b1010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010'
    + 'ffc00011080008001003011100021101031101'
    + 'ffc4001f0000010501010101010100000000000000000102030405060708090a0b'
    + 'ffc400b5100002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa'
    + 'ffc4001f0100030101010101010101010000000000000102030405060708090a0b'
    + 'ffc400b51100020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa'
    + 'ffdd00040001'
    + 'ffda000c03010002110311003f00f0df067eca9feaff00e25be9fc15e46033edb53e0785bc51f87df3ffd09bc19fb2a7fabff896fa7f057bd80cfb6d4fd4385bc51f87df3fffd9',
    'hex',
  ),
);

// 同じ 16x8 RGB 画像の進行式（Progressive SOF2 + 10 回の SOS スキャン + スキャン間 DHT + FF 00）JPEG。
export const SAMPLE_PROGRESSIVE_JPEG = new Uint8Array(
  Buffer.from(
    'ffd8ffe000104a46494600010100000100010000'
    + 'ffdb004300030202020202030202020303030304060404040404080606050609080a0a090809090a0c0f0c0a0b0e0b09090d110d0e0f101011100a0c12131210130f101010'
    + 'ffdb00430103030304030408040408100b090b1010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010'
    + 'ffc20011080008001003011100021101031101'
    + 'ffc40014000100000000000000000000000000000006'
    + 'ffc400160101010100000000000000000000000000050407'
    + 'ffda000c030100021003100000010d180f1bd1ff00'
    + 'ffc400161000030000000000000000000000000000000406'
    + 'ffda00080101000105024e544e54'
    + 'ffc4001811000203000000000000000000000000000005062131'
    + 'ffda0008010301013f015728cb15ca32cf'
    + 'ffc400161100030000000000000000000000000000000304'
    + 'ffda0008010201013f0145e22f3f'
    + 'ffc400161000030000000000000000000000000000000123'
    + 'ffda0008010100063f025314cf'
    + 'ffc40015100101000000000000000000000000000000f1'
    + 'ffda0008010100013f219a9a'
    + 'ffda000c0301000200030000001043'
    + 'ffc40014110100000000000000000000000000000010'
    + 'ffda0008010301013f10377f'
    + 'ffc400161100030000000000000000000000000000002131'
    + 'ffda0008010201013f109324cf'
    + 'ffc40015100101000000000000000000000000000000a1'
    + 'ffda0008010100013f1098cc7fffd9',
    'hex',
  ),
);

// 8x8 RGBA Lossless WebP (VP8L)。
export const SAMPLE_LOSSLESS_WEBP = new Uint8Array(
  Buffer.from(
    '524946462c000000574542505650384c200000002f07c00100b98ce87fec0a518882f73f2024204cf17fa7e6c080444c00d8de00',
    'hex',
  ),
);

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
] as const;

export function concatUint8(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function buildJpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  const segLen = payload.byteLength + 2;
  const out = new Uint8Array(2 + segLen);
  out[0] = 0xff;
  out[1] = marker & 0xff;
  out[2] = (segLen >>> 8) & 0xff;
  out[3] = segLen & 0xff;
  out.set(payload, 4);
  return out;
}

export function injectJpegSegmentsAfterSoi(
  baseJpeg: Uint8Array,
  segments: readonly Uint8Array[],
): Uint8Array {
  return concatUint8(baseJpeg.subarray(0, 2), ...segments, baseJpeg.subarray(2));
}

export function buildRichExifPayload(options: {
  orientation?: number | null;
  littleEndian?: boolean;
  includeThumbnailWithEoi?: boolean;
  extraPaddingBytes?: number;
}): Uint8Array {
  const le = options.littleEndian ?? true;
  const u16 = (v: number): Uint8Array =>
    le ? Uint8Array.of(v & 0xff, (v >>> 8) & 0xff) : Uint8Array.of((v >>> 8) & 0xff, v & 0xff);
  const u32 = (v: number): Uint8Array =>
    le
      ? Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff)
      : Uint8Array.of((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  const shortInline = (v: number): Uint8Array =>
    le ? Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, 0, 0) : Uint8Array.of((v >>> 8) & 0xff, v & 0xff, 0, 0);

  const makeBytes = new TextEncoder().encode('SecretCameraMaker_Shibuya_35.6580_139.7016\0');
  const dateBytes = new TextEncoder().encode('2026:12:30 15:45:12\0');
  const padBytes = new Uint8Array(options.extraPaddingBytes ?? 0).fill(0x58);
  const thumbBytes = options.includeThumbnailWithEoi !== false
    ? SAMPLE_BASELINE_JPEG
    : new Uint8Array(0);

  const entries: Array<{ tag: number; type: number; count: number; valOrOffset: Uint8Array }> = [];
  const hasOrientation = options.orientation !== undefined && options.orientation !== null;

  const entryCount = 3 + (hasOrientation ? 1 : 0);
  const ifd0Offset = 8;
  const ifd0Size = 2 + entryCount * 12 + 4;
  const makeOffset = ifd0Offset + ifd0Size;
  const dateOffset = makeOffset + makeBytes.byteLength;
  const gpsIfdOffset = dateOffset + dateBytes.byteLength;
  const gpsIfdBytes = concatUint8(
    u16(1),
    u16(0x0001),
    u16(2),
    u32(2),
    Uint8Array.of(0x4e, 0x00, 0x00, 0x00),
    u32(0),
  );
  const padOffset = gpsIfdOffset + gpsIfdBytes.byteLength;
  const ifd1Offset = padOffset + padBytes.byteLength;
  const thumbOffset = ifd1Offset + (thumbBytes.byteLength > 0 ? 2 + 2 * 12 + 4 : 0);

  entries.push({ tag: 0x010f, type: 2, count: makeBytes.byteLength, valOrOffset: u32(makeOffset) });
  if (hasOrientation) {
    entries.push({
      tag: 0x0112,
      type: 3,
      count: 1,
      valOrOffset: shortInline(options.orientation!),
    });
  }
  entries.push({ tag: 0x0132, type: 2, count: dateBytes.byteLength, valOrOffset: u32(dateOffset) });
  entries.push({ tag: 0x8825, type: 4, count: 1, valOrOffset: u32(gpsIfdOffset) });

  const ifd0Bytes = concatUint8(
    u16(entries.length),
    ...entries.map((e) => concatUint8(u16(e.tag), u16(e.type), u32(e.count), e.valOrOffset)),
    u32(thumbBytes.byteLength > 0 ? ifd1Offset : 0),
  );

  const ifd1Bytes = thumbBytes.byteLength > 0
    ? concatUint8(
        u16(2),
        u16(0x0201), u16(4), u32(1), u32(thumbOffset),
        u16(0x0202), u16(4), u32(1), u32(thumbBytes.byteLength),
        u32(0),
      )
    : new Uint8Array(0);

  const tiffHeader = concatUint8(
    le ? Uint8Array.of(0x49, 0x49) : Uint8Array.of(0x4d, 0x4d),
    u16(0x002a),
    u32(ifd0Offset),
  );

  return concatUint8(
    Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0x00, 0x00),
    tiffHeader,
    ifd0Bytes,
    makeBytes,
    dateBytes,
    gpsIfdBytes,
    padBytes,
    ifd1Bytes,
    thumbBytes,
  );
}

export function inspectJpegExifSegments(jpeg: Uint8Array): {
  exifCount: number;
  orientation: number | null;
  exifSegmentLengths: number[];
} {
  let offset = 2;
  let exifCount = 0;
  let orientation: number | null = null;
  const exifSegmentLengths: number[] = [];
  while (offset + 4 <= jpeg.byteLength && jpeg[offset] === 0xff) {
    while (offset < jpeg.byteLength && jpeg[offset] === 0xff) offset += 1;
    const marker = jpeg[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01) continue;
    const segLen = ((jpeg[offset]! << 8) | jpeg[offset + 1]!) >>> 0;
    const payload = jpeg.subarray(offset + 2, offset + segLen);
    if (
      marker === 0xe1
      && payload.byteLength >= 6
      && new TextDecoder().decode(payload.subarray(0, 6)) === 'Exif\0\0'
    ) {
      exifCount += 1;
      exifSegmentLengths.push(segLen + 2);
      const tiff = payload.subarray(6);
      const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
      const r16 = (at: number) =>
        be ? ((tiff[at]! << 8) | tiff[at + 1]!) : (tiff[at]! | (tiff[at + 1]! << 8));
      const r32 = (at: number) =>
        be
          ? (((tiff[at]! << 24) | (tiff[at + 1]! << 16) | (tiff[at + 2]! << 8) | tiff[at + 3]!) >>> 0)
          : ((tiff[at]! | (tiff[at + 1]! << 8) | (tiff[at + 2]! << 16) | (tiff[at + 3]! << 24)) >>> 0);
      const ifd0 = r32(4);
      const count = r16(ifd0);
      for (let i = 0; i < count; i += 1) {
        const entry = ifd0 + 2 + i * 12;
        if (r16(entry) === 0x0112) {
          orientation = r16(entry + 8);
        }
      }
    }
    offset += segLen;
  }
  return { exifCount, orientation, exifSegmentLengths };
}

export function decodeJpegToRgb(bytes: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Invalid JPEG SOI');
  const qTables = new Map<number, Int32Array>();
  const huffTables: [Map<number, Map<number, number>>, Map<number, Map<number, number>>] = [
    new Map(),
    new Map(),
  ];
  let width = 0;
  let height = 0;
  let mcuCols = 0;
  let mcuRows = 0;
  interface ComponentState {
    id: number;
    tq: number;
    blocks: Int32Array[];
  }
  let comps: ComponentState[] = [];
  const compById = new Map<number, ComponentState>();
  let restartInterval = 0;
  let off = 2;

  const buildHuff = (counts: Uint8Array, syms: Uint8Array): Map<number, number> => {
    const map = new Map<number, number>();
    let code = 0;
    let idx = 0;
    for (let len = 1; len <= 16; len += 1) {
      const n = counts[len - 1] ?? 0;
      for (let i = 0; i < n; i += 1) {
        map.set((len << 16) | code, syms[idx++]!);
        code += 1;
      }
      code <<= 1;
    }
    return map;
  };

  while (off < bytes.byteLength) {
    if (bytes[off] !== 0xff) throw new Error(`Expected JPEG marker at ${off}`);
    while (off < bytes.byteLength && bytes[off] === 0xff) off += 1;
    const marker = bytes[off++]!;
    if (marker === 0xd9) break;
    if (marker === 0x01) continue;
    const segLen = ((bytes[off]! << 8) | bytes[off + 1]!) >>> 0;
    const segEnd = off + segLen;
    let p = off + 2;

    if (marker === 0xdb) {
      while (p < segEnd) {
        const pqTq = bytes[p++]!;
        const pq = pqTq >> 4;
        const tq = pqTq & 15;
        const qt = new Int32Array(64);
        for (let i = 0; i < 64; i += 1) {
          qt[ZIGZAG[i]!] = pq ? ((bytes[p]! << 8) | bytes[p + 1]!) : bytes[p]!;
          p += pq ? 2 : 1;
        }
        qTables.set(tq, qt);
      }
      off = segEnd;
    } else if (marker === 0xc0 || marker === 0xc2) {
      height = (bytes[p + 1]! << 8) | bytes[p + 2]!;
      width = (bytes[p + 3]! << 8) | bytes[p + 4]!;
      const nf = bytes[p + 5]!;
      p += 6;
      mcuCols = Math.ceil(width / 8);
      mcuRows = Math.ceil(height / 8);
      comps = [];
      compById.clear();
      for (let i = 0; i < nf; i += 1) {
        const id = bytes[p]!;
        const hv = bytes[p + 1]!;
        const tq = bytes[p + 2]!;
        p += 3;
        if (hv !== 0x11) throw new Error('Test decoder supports 1x1 subsampling');
        const c: ComponentState = {
          id,
          tq,
          blocks: Array.from({ length: mcuRows * mcuCols }, () => new Int32Array(64)),
        };
        comps.push(c);
        compById.set(id, c);
      }
      off = segEnd;
    } else if (marker === 0xc4) {
      while (p < segEnd) {
        const tcTh = bytes[p++]!;
        const counts = bytes.subarray(p, p + 16);
        p += 16;
        let total = 0;
        for (let i = 0; i < 16; i += 1) total += counts[i]!;
        const syms = bytes.subarray(p, p + total);
        p += total;
        huffTables[(tcTh >> 4) as 0 | 1].set(tcTh & 15, buildHuff(counts, syms));
      }
      off = segEnd;
    } else if (marker === 0xdd) {
      restartInterval = (bytes[p]! << 8) | bytes[p + 1]!;
      off = segEnd;
    } else if (marker === 0xda) {
      const ns = bytes[p++]!;
      const scanComps: Array<{ comp: ComponentState; td: number; ta: number; dcPred: number }> = [];
      for (let i = 0; i < ns; i += 1) {
        const cs = bytes[p++]!;
        const tdTa = bytes[p++]!;
        const comp = compById.get(cs);
        if (!comp) throw new Error(`Missing component ${cs}`);
        scanComps.push({ comp, td: tdTa >> 4, ta: tdTa & 15, dcPred: 0 });
      }
      const ss = bytes[p++]!;
      const se = bytes[p++]!;
      const ahAl = bytes[p++]!;
      const ah = ahAl >> 4;
      const al = ahAl & 15;

      let scanEnd = segEnd;
      while (scanEnd < bytes.byteLength) {
        if (bytes[scanEnd] !== 0xff) {
          scanEnd += 1;
          continue;
        }
        let q = scanEnd + 1;
        while (q < bytes.byteLength && bytes[q] === 0xff) q += 1;
        const nm = bytes[q]!;
        if (nm === 0x00 || (nm >= 0xd0 && nm <= 0xd7)) {
          scanEnd = q + 1;
          continue;
        }
        break;
      }

      let sp = segEnd;
      let bitBuf = 0;
      let bitCnt = 0;
      let eobRun = 0;
      const resetScanState = () => {
        bitBuf = 0;
        bitCnt = 0;
        eobRun = 0;
        for (const sc of scanComps) sc.dcPred = 0;
      };
      const nextBit = (): number => {
        if (bitCnt === 0) {
          const b = bytes[sp++]!;
          if (b === 0xff) {
            while (bytes[sp] === 0xff) sp += 1;
            const m = bytes[sp++]!;
            if (m !== 0x00) throw new Error(`Unexpected marker in scan: ${m.toString(16)}`);
          }
          bitBuf = b;
          bitCnt = 8;
        }
        bitCnt -= 1;
        return (bitBuf >> bitCnt) & 1;
      };
      const readBits = (n: number): number => {
        let v = 0;
        for (let i = 0; i < n; i += 1) v = (v << 1) | nextBit();
        return v;
      };
      const receiveExtend = (s: number): number => {
        if (s === 0) return 0;
        const v = readBits(s);
        return v < (1 << (s - 1)) ? v - ((1 << s) - 1) : v;
      };
      const decodeHuff = (tbl: Map<number, number> | undefined): number => {
        if (!tbl) throw new Error('Missing Huffman table');
        let code = 0;
        for (let len = 1; len <= 16; len += 1) {
          code = (code << 1) | nextBit();
          const key = (len << 16) | code;
          const found = tbl.get(key);
          if (found !== undefined) return found;
        }
        throw new Error('Huffman decode failed');
      };
      const consumeRestartIfDue = (mcuIdx: number) => {
        if (restartInterval > 0 && mcuIdx > 0 && mcuIdx % restartInterval === 0) {
          bitBuf = 0;
          bitCnt = 0;
          if (bytes[sp] === 0xff && bytes[sp + 1]! >= 0xd0 && bytes[sp + 1]! <= 0xd7) {
            sp += 2;
          }
          resetScanState();
        }
      };

      const totalBlocks = mcuRows * mcuCols;
      for (let bIdx = 0; bIdx < totalBlocks; bIdx += 1) {
        consumeRestartIfDue(bIdx);
        if (ss === 0 && ah === 0) {
          for (const sc of scanComps) {
            const blk = sc.comp.blocks[bIdx]!;
            const s = decodeHuff(huffTables[0].get(sc.td));
            sc.dcPred += receiveExtend(s);
            blk[0] = sc.dcPred << al;
            if (se > 0) {
              const acTbl = huffTables[1].get(sc.ta);
              let k = 1;
              while (k <= se) {
                const rs = decodeHuff(acTbl);
                const r = rs >> 4;
                const sz = rs & 15;
                if (sz === 0) {
                  if (r === 15) {
                    k += 16;
                    continue;
                  }
                  break;
                }
                k += r;
                blk[ZIGZAG[k]!] = receiveExtend(sz) << al;
                k += 1;
              }
            }
          }
        } else if (ss === 0 && ah > 0) {
          for (const sc of scanComps) {
            sc.comp.blocks[bIdx]![0]! |= nextBit() << al;
          }
        } else if (ss > 0 && ah === 0) {
          const sc = scanComps[0]!;
          const blk = sc.comp.blocks[bIdx]!;
          if (eobRun > 0) {
            eobRun -= 1;
            continue;
          }
          const acTbl = huffTables[1].get(sc.ta);
          let k = ss;
          while (k <= se) {
            const rs = decodeHuff(acTbl);
            const r = rs >> 4;
            const sz = rs & 15;
            if (sz !== 0) {
              k += r;
              blk[ZIGZAG[k]!] = receiveExtend(sz) << al;
              k += 1;
            } else if (r === 15) {
              k += 16;
            } else {
              eobRun = (1 << r) - 1 + (r > 0 ? readBits(r) : 0);
              break;
            }
          }
        } else {
          const sc = scanComps[0]!;
          const blk = sc.comp.blocks[bIdx]!;
          const acTbl = huffTables[1].get(sc.ta);
          const p1 = 1 << al;
          const m1 = (-1) << al;
          let k = ss;
          if (eobRun === 0) {
            while (k <= se) {
              const rs = decodeHuff(acTbl);
              let r = rs >> 4;
              const sz = rs & 15;
              let newCoeff = 0;
              if (sz !== 0) {
                newCoeff = nextBit() ? p1 : m1;
              } else if (r !== 15) {
                eobRun = (1 << r) + (r > 0 ? readBits(r) : 0);
                break;
              }
              do {
                const z = ZIGZAG[k]!;
                if (blk[z] !== 0) {
                  if (nextBit() === 1 && (blk[z]! & p1) === 0) {
                    blk[z]! += blk[z]! >= 0 ? p1 : m1;
                  }
                } else {
                  if (r === 0) break;
                  r -= 1;
                }
                k += 1;
              } while (k <= se);
              if (newCoeff !== 0 && k <= se) {
                blk[ZIGZAG[k]!] = newCoeff;
                k += 1;
              }
            }
          }
          if (eobRun > 0) {
            for (; k <= se; k += 1) {
              const z = ZIGZAG[k]!;
              if (blk[z] !== 0 && (blk[z]! & p1) === 0) {
                if (nextBit() === 1) blk[z]! += blk[z]! >= 0 ? p1 : m1;
              }
            }
            eobRun -= 1;
          }
        }
      }
      off = scanEnd;
    } else {
      off = segEnd;
    }
  }

  const idctBlock = (coeffs: Int32Array, qt: Int32Array): Float64Array => {
    const out = new Float64Array(64);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        let sum = 0;
        for (let v = 0; v < 8; v += 1) {
          const cv = v === 0 ? Math.SQRT1_2 : 1;
          const cosY = Math.cos(((2 * y + 1) * v * Math.PI) / 16);
          for (let u = 0; u < 8; u += 1) {
            const cu = u === 0 ? Math.SQRT1_2 : 1;
            const idx = v * 8 + u;
            sum += cu * cv * (coeffs[idx]! * qt[idx]!) * Math.cos(((2 * x + 1) * u * Math.PI) / 16) * cosY;
          }
        }
        out[y * 8 + x] = sum / 4 + 128;
      }
    }
    return out;
  };

  const planes = comps.map((c) => c.blocks.map((b) => idctBlock(b, qTables.get(c.tq)!)));
  const rgb = new Uint8Array(width * height * 3);
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      const bIdx = Math.floor(py / 8) * mcuCols + Math.floor(px / 8);
      const inIdx = (py % 8) * 8 + (px % 8);
      const yVal = planes[0]![bIdx]![inIdx]!;
      const cbVal = planes[1] ? planes[1][bIdx]![inIdx]! - 128 : 0;
      const crVal = planes[2] ? planes[2][bIdx]![inIdx]! - 128 : 0;
      const o = (py * width + px) * 3;
      rgb[o] = clamp(yVal + 1.402 * crVal);
      rgb[o + 1] = clamp(yVal - 0.344136 * cbVal - 0.714136 * crVal);
      rgb[o + 2] = clamp(yVal + 1.772 * cbVal);
    }
  }
  return { width, height, rgb };
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc ^= bytes[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.byteLength);
  const len = data.byteLength;
  out[0] = (len >>> 24) & 0xff;
  out[1] = (len >>> 16) & 0xff;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  out.set(typeBytes, 4);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + len));
  out[8 + len] = (crc >>> 24) & 0xff;
  out[9 + len] = (crc >>> 16) & 0xff;
  out[10 + len] = (crc >>> 8) & 0xff;
  out[11 + len] = crc & 0xff;
  return out;
}

export function buildRgbPngWithMetadata(
  width: number,
  height: number,
  extraChunks: readonly Uint8Array[] = [],
): { png: Uint8Array; pixels: Uint8Array } {
  const pixels = new Uint8Array(width * height * 3);
  const rawScanlines = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    rawScanlines[y * (1 + width * 3)] = 0;
    for (let x = 0; x < width; x += 1) {
      const r = (x * 29 + y * 7) & 0xff;
      const g = (x * 13 + y * 37) & 0xff;
      const b = (x * 41 + y * 19) & 0xff;
      const pOff = (y * width + x) * 3;
      pixels[pOff] = r;
      pixels[pOff + 1] = g;
      pixels[pOff + 2] = b;
      const sOff = y * (1 + width * 3) + 1 + x * 3;
      rawScanlines[sOff] = r;
      rawScanlines[sOff + 1] = g;
      rawScanlines[sOff + 2] = b;
    }
  }
  const ihdr = new Uint8Array(13);
  ihdr[0] = (width >>> 24) & 0xff;
  ihdr[1] = (width >>> 16) & 0xff;
  ihdr[2] = (width >>> 8) & 0xff;
  ihdr[3] = width & 0xff;
  ihdr[4] = (height >>> 24) & 0xff;
  ihdr[5] = (height >>> 16) & 0xff;
  ihdr[6] = (height >>> 8) & 0xff;
  ihdr[7] = height & 0xff;
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idatData = new Uint8Array(deflateSync(rawScanlines));
  const png = concatUint8(
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    buildPngChunk('IHDR', ihdr),
    ...extraChunks,
    buildPngChunk('IDAT', idatData),
    buildPngChunk('IEND', new Uint8Array(0)),
  );
  return { png, pixels };
}

export function decodeRgbPng(bytes: Uint8Array): { width: number; height: number; pixels: Uint8Array } {
  let offset = 8;
  let width = 0;
  let height = 0;
  const idatParts: Uint8Array[] = [];
  while (offset + 12 <= bytes.byteLength) {
    const len = (((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0);
    const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = (((data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!) >>> 0);
      height = (((data[4]! << 24) | (data[5]! << 16) | (data[6]! << 8) | data[7]!) >>> 0);
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }
  const decompressed = new Uint8Array(inflateSync(concatUint8(...idatParts)));
  const pixels = new Uint8Array(width * height * 3);
  const stride = 1 + width * 3;
  for (let y = 0; y < height; y += 1) {
    if (decompressed[y * stride] !== 0) throw new Error('Unsupported filter in test decoder');
    pixels.set(decompressed.subarray(y * stride + 1, (y + 1) * stride), y * width * 3);
  }
  return { width, height, pixels };
}

export function buildExtendedWebpWithMetadata(options: {
  iccBytes?: Uint8Array;
  exifBytes?: Uint8Array;
  xmpBytes?: Uint8Array;
}): Uint8Array {
  const vp8lChunk = SAMPLE_LOSSLESS_WEBP.subarray(12);
  let flags = 0x10;
  const chunks: Uint8Array[] = [];

  const makeRiffChunk = (fourCc: string, payload: Uint8Array): Uint8Array => {
    const pad = payload.byteLength % 2;
    const out = new Uint8Array(8 + payload.byteLength + pad);
    out.set(new TextEncoder().encode(fourCc), 0);
    const l = payload.byteLength;
    out[4] = l & 0xff;
    out[5] = (l >>> 8) & 0xff;
    out[6] = (l >>> 16) & 0xff;
    out[7] = (l >>> 24) & 0xff;
    out.set(payload, 8);
    return out;
  };

  if (options.iccBytes) {
    flags |= 0x20;
    chunks.push(makeRiffChunk('ICCP', options.iccBytes));
  }
  chunks.push(vp8lChunk);
  if (options.exifBytes) {
    flags |= 0x08;
    chunks.push(makeRiffChunk('EXIF', options.exifBytes));
  }
  if (options.xmpBytes) {
    flags |= 0x04;
    chunks.push(makeRiffChunk('XMP ', options.xmpBytes));
  }

  const vp8xPayload = new Uint8Array(10);
  vp8xPayload[0] = flags;
  vp8xPayload[4] = 7;
  vp8xPayload[7] = 7;
  const vp8xChunk = makeRiffChunk('VP8X', vp8xPayload);

  const body = concatUint8(new TextEncoder().encode('WEBP'), vp8xChunk, ...chunks);
  const riffHeader = new Uint8Array(8);
  riffHeader.set(new TextEncoder().encode('RIFF'), 0);
  riffHeader[4] = body.byteLength & 0xff;
  riffHeader[5] = (body.byteLength >>> 8) & 0xff;
  riffHeader[6] = (body.byteLength >>> 16) & 0xff;
  riffHeader[7] = (body.byteLength >>> 24) & 0xff;
  return concatUint8(riffHeader, body);
}
