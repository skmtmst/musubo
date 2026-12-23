import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { limitD1Patterns } from './d1-pattern-limit.js';

const limited = new Database(':memory:');
limitD1Patterns(limited);
const native = new Database(':memory:');

test.each([
  ['%a_%', 'xAbc'], ['あ%', 'あい'], ['%\\%%', '5%'], ['%\\_%', 'a_b'], ['%\\_%', 'ab'], ['A.B', 'a.b'], ['A.B', 'axb'], ['a-b%', 'A-Bc'], [null, 'a'], ['a', null],
])('LIKE は上限までは元の SQLite と同じ: %s / %s', (pattern, value) => {
  for (const sql of ['SELECT ? LIKE ? AS v', "SELECT ? LIKE ? ESCAPE '\\' AS v"]) {
    expect(limited.prepare(sql).get(value, pattern)).toEqual(native.prepare(sql).get(value, pattern));
  }
});
test.each([
  ['*[^0-9A-Fa-f]*', '16a34a'], ['*[^0-9A-Fa-f]*', '16a34z'], ['[0-9][0-9]-*', '20-1'], ['*[+-]??:??', 'x+09:00'],
  ['*[^A-Za-z0-9_-]*', 'a-b_1'], ['*[^A-Za-z0-9_-]*', 'a b'], ['A*', 'abc'], ['[]a]', ']'], [null, 'a'],
])('GLOB は上限までは元の SQLite と同じ: %s / %s', (pattern, value) => {
  const sql = 'SELECT ? GLOB ? AS v';
  expect(limited.prepare(sql).get(value, pattern)).toEqual(native.prepare(sql).get(value, pattern));
});
test('50バイトは通し、51バイトから断る', () => {
  for (const sql of ['SELECT ? LIKE ? AS v', "SELECT ? LIKE ? ESCAPE '\\' AS v", 'SELECT ? GLOB ? AS v']) {
    expect(() => limited.prepare(sql).get('x', 'a'.repeat(50))).not.toThrow();
    expect(() => limited.prepare(sql).get('x', 'a'.repeat(51))).toThrow('LIKE or GLOB pattern too complex');
    expect(() => limited.prepare(sql).get('x', `%${'あ'.repeat(17)}%`)).toThrow('LIKE or GLOB pattern too complex');
  }
});
