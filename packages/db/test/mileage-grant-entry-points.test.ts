/**
 * マイルの台帳と付与の山へ書く口の一覧。付与の山を作る口は、引けなかった分を先に埋める共通の書き換え（grantLotWrite）を通す。
 * 新しい書き込みの口が増えたら、この一覧に足す前に、山を作るか・共通の書き換えを通すかを確かめる。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const repo = join(import.meta.dirname, '..', '..', '..');
const WRITE = /INSERT\s+(?:OR\s+IGNORE\s+)?INTO\s+mileage_(?:ledger|grant_lots)\b/g;

function sources(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules') return [];
    if (statSync(path).isDirectory()) return sources(path, pattern);
    return pattern.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

function writesByFile(): Record<string, number> {
  const files = [
    ...sources(join(repo, 'packages', 'db', 'src'), /\.ts$/),
    ...sources(join(repo, 'apps', 'worker', 'src'), /\.ts$/),
    ...sources(join(repo, 'packages', 'db', 'migrations'), /\.sql$/),
  ];
  const found: Record<string, number> = {};
  for (const file of files) {
    const count = readFileSync(file, 'utf8').match(WRITE)?.length ?? 0;
    if (count) found[relative(repo, file)] = count;
  }
  return found;
}

describe('マイルの台帳と付与の山へ書く口', () => {
  it('書く口は一覧のとおりで、増えていない', () => {
    expect(writesByFile()).toEqual({
      // 付与の山を作る口（台帳へ書くと trigger が山を作る・確定で山を作る）。
      'packages/db/src/mileage/events.ts': 1, // 自動の付与（決めごと・タグ・紹介・成果・自動の動き・友だち追加）と取消の条件
      'packages/db/src/mileage/adjustments-post.ts': 1, // 手の調整（二者承認の承認もここ）
      'packages/db/src/mileage/approvals.ts': 3, // 確定待ちの確定で山を作る1つと、取消の逆向きの行2つ（山を作らない）
      // 山を作らない口。
      'packages/db/src/mileage/rewards-reservation.ts': 1, // 交換の消費
      'packages/db/src/mileage/rewards-refunds.ts': 1, // 交換の返却（逆向きの行）
      // 付与の山ができる前に一度だけ流した、過去の記録の写し（山は 275 の写しで作った）。
      'packages/db/migrations/062_mileage_admin_and_activity_rules.sql': 5,
      'packages/db/migrations/063_webinar_instagram_mileage.sql': 5,
      // 山を作る trigger と、作った時の写し。
      'packages/db/migrations/275_mileage_rewards.sql': 2,
    });
  }, 120_000);

  it.each([
    'packages/db/src/mileage/events.ts',
    'packages/db/src/mileage/adjustments-post.ts',
    'packages/db/src/mileage/approvals.ts',
  ])('付与の山を作る口 %s は、引けなかった分を先に埋める共通の書き換えを通す', (file) => {
    expect(readFileSync(join(repo, file), 'utf8')).toContain('grantLotWrite(');
  });
});
