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

/** 試験内で生成する最小合成 JPEG（SOI + APP0 + EOI の合成バイト列）。 */
export function makeSyntheticJpeg(): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ]);
}

/** 壊れた画像バイト列（PNG の先頭印だけで途中欠損）。 */
export function makeCorruptedImage(): Uint8Array {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef]);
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
  return Buffer.concat([header, Buffer.from('synthetic-cvd-body', 'ascii')]);
}

export async function writeSyntheticDbDir(
  dir: string,
  options: { mainIssuedAtSeconds: number; dailyIssuedAtSeconds: number; mainVersion?: number; dailyVersion?: number },
): Promise<void> {
  await writeFile(
    join(dir, 'main.cvd'),
    makeSyntheticCvd({ version: options.mainVersion ?? 62, issuedAtSeconds: options.mainIssuedAtSeconds }),
  );
  await writeFile(
    join(dir, 'daily.cvd'),
    makeSyntheticCvd({ version: options.dailyVersion ?? 27500, issuedAtSeconds: options.dailyIssuedAtSeconds }),
  );
}
