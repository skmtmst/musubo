import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { containsText, equalsText, excludesText, startsWithText } from '../src/text-search.js';

const db = new Database(':memory:');
afterAll(() => db.close());
const values = [null, '', 'ABC', 'xabcx', '田中 太郎', '田中　ＡＢＣ', 'ＡＢＣ', 'ａｂｃ', 'É', 'é', '50%引き', '50円引き', 'a_b', 'axb', 'a\\b', "it's", '行1\n行2', '👨‍👩‍👧家族', 12, 1.5];
const words = ['', 'abc', 'AbC', '田中', '太郎', 'ＡＢＣ', 'é', '%', '50%', '_', 'a_b', '\\', "'", '\n', '👩', '12', '1.5', 'なし'];
const escape = (word: string) => word.replace(/[\\%_]/g, '\\$&');

describe('文字を探す部品は LIKE と同じ人・物に当たる', () => {
  it.each([
    ['含む', containsText('v'), "v LIKE ? ESCAPE '\\'", (word: string) => `%${escape(word)}%`],
    ['含まない', excludesText('v'), "v NOT LIKE ? ESCAPE '\\'", (word: string) => `%${escape(word)}%`],
    ['始まる', startsWithText('v'), "v LIKE ? ESCAPE '\\'", (word: string) => `${escape(word)}%`],
    ['同じ', equalsText('v'), "v LIKE ? ESCAPE '\\'", escape],
  ])('%s', (_, current, like, pattern) => {
    const run = (sql: string, value: unknown, word: string) => (db.prepare(`SELECT ${sql} AS hit FROM (SELECT ? AS v)`).get(word, value) as { hit: number | null }).hit;
    const different = values.flatMap((value) => words.flatMap((word) => {
      const [actual, expected] = [run(current, value, word), run(like, value, pattern(word))];
      return actual === expected ? [] : [{ value, word, actual, expected }];
    }));
    expect(different).toEqual([]);
  });
});
