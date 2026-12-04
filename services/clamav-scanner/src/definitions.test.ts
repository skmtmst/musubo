import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createFileSystemDefinitionChecker, parseCvdHeader } from './definitions.js';
import { makeSyntheticCvd, writeSyntheticDbDir } from './test-fixtures.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'clamav-defs-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('ウイルス定義の鮮度検査', () => {
  test('有効な CVD ヘッダーから版と発行時刻を正しく読む', () => {
    const issued = 1_796_180_000;
    const cvd = makeSyntheticCvd({ version: 27512, issuedAtSeconds: issued, signatures: 2048 });
    const parsed = parseCvdHeader(cvd);
    expect(parsed).toMatchObject({
      buildTimeRaw: '02 Dec 2026 00-00 +0000',
      version: 27512,
      signatures: 2048,
      functionalityLevel: 90,
      issuedAtMs: issued * 1000,
    });
  });

  test('main・daily・bytecode がそろい 24 時間以内なら最新として通し bundleId を返す', async () => {
    const dir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    await writeSyntheticDbDir(dir, {
      mainIssuedAtSeconds: nowSeconds - 30 * 86_400,
      dailyIssuedAtSeconds: nowSeconds - 3 * 3600,
      mainVersion: 63,
      dailyVersion: 27501,
      bytecodeVersion: 339,
    });
    const checker = createFileSystemDefinitionChecker({ dbDir: dir, maxAgeSeconds: 86_400 });
    const result = await checker.check(nowSeconds * 1000);
    expect(result.fresh).toBe(true);
    if (result.fresh) {
      expect(result.mainVersion).toBe(63);
      expect(result.dailyVersion).toBe(27501);
      expect(result.bytecodeVersion).toBe(339);
      expect(result.ageSeconds).toBe(3 * 3600);
      expect(result.bundleId.startsWith('m63-d27501-b339-')).toBe(true);
    }
  });

  test('ファイルの更新日時だけ新しくしても定義本体の発行時刻が 24 時間超なら期限切れにする', async () => {
    const dir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    await writeSyntheticDbDir(dir, {
      mainIssuedAtSeconds: nowSeconds - 10 * 86_400,
      dailyIssuedAtSeconds: nowSeconds - (24 * 3600 + 60),
    });
    const nowDate = new Date(nowSeconds * 1000);
    await utimes(join(dir, 'daily.cvd'), nowDate, nowDate);

    const checker = createFileSystemDefinitionChecker({ dbDir: dir, maxAgeSeconds: 86_400 });
    const result = await checker.check(nowSeconds * 1000);
    expect(result.fresh).toBe(false);
    if (!result.fresh) {
      expect(result.reason).toBe('definitions_stale');
    }
  });

  test('main・daily・bytecode のいずれかが欠けている場合は失敗にする', async () => {
    const dir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    await writeSyntheticDbDir(dir, {
      mainIssuedAtSeconds: nowSeconds - 86_400,
      dailyIssuedAtSeconds: nowSeconds - 600,
    });
    await rm(join(dir, 'bytecode.cvd'));
    const checker = createFileSystemDefinitionChecker({ dbDir: dir });
    expect(await checker.check(nowSeconds * 1000)).toEqual({
      fresh: false,
      reason: 'definitions_missing',
    });
  });

  test('ヘッダーが壊れた定義ファイルは読み取り不能として失敗にする', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'main.cvd'), Buffer.from('broken-header'));
    await writeFile(join(dir, 'daily.cvd'), Buffer.from('broken-header'));
    await writeFile(join(dir, 'bytecode.cvd'), Buffer.from('broken-header'));
    const checker = createFileSystemDefinitionChecker({ dbDir: dir });
    expect(await checker.check(1_796_200_000_000)).toEqual({
      fresh: false,
      reason: 'definitions_unreadable',
    });
  });

  test('manifest の版と実ファイルの版が食い違う場合は失敗にする', async () => {
    const dir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    await writeSyntheticDbDir(dir, {
      mainIssuedAtSeconds: nowSeconds - 86_400,
      dailyIssuedAtSeconds: nowSeconds - 600,
      mainVersion: 62,
      dailyVersion: 27501,
      bytecodeVersion: 339,
    });
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({ mainVersion: 62, dailyVersion: 27501, bytecodeVersion: 999 }),
      'utf8',
    );
    const checker = createFileSystemDefinitionChecker({ dbDir: dir });
    expect(await checker.check(nowSeconds * 1000)).toEqual({
      fresh: false,
      reason: 'definitions_manifest_mismatch',
    });
  });

  test('カスタム定義ファイル（custom-*.ndb）の内容が変わると bundleId が変わり、manifest 不一致は拒否する', async () => {
    const dir = await makeTempDir();
    const nowSeconds = 1_796_200_000;
    await writeSyntheticDbDir(dir, {
      mainIssuedAtSeconds: nowSeconds - 86_400,
      dailyIssuedAtSeconds: nowSeconds - 600,
      mainVersion: 63,
      dailyVersion: 27501,
      bytecodeVersion: 339,
    });
    const checker = createFileSystemDefinitionChecker({ dbDir: dir });

    await writeFile(join(dir, 'custom-rules-v1.ndb'), 'RuleV1:0:*:5631\n', 'utf8');
    const r1 = await checker.check(nowSeconds * 1000);
    expect(r1.fresh).toBe(true);

    await rm(join(dir, 'custom-rules-v1.ndb'));
    await writeFile(join(dir, 'custom-rules-v2.ndb'), 'RuleV2:0:*:5632\n', 'utf8');
    const r2 = await checker.check(nowSeconds * 1000);
    expect(r2.fresh).toBe(true);
    if (r1.fresh && r2.fresh) {
      expect(r2.bundleId).not.toBe(r1.bundleId);
    }

    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({
        mainVersion: 63,
        dailyVersion: 27501,
        bytecodeVersion: 339,
        files: { 'custom-rules-v2.ndb': { sha256: '0'.repeat(64), bytes: 16 } },
      }),
      'utf8',
    );
    expect(await checker.check(nowSeconds * 1000)).toEqual({
      fresh: false,
      reason: 'definitions_manifest_mismatch',
    });
  });
});
