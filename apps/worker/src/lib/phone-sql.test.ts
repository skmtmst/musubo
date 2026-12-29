import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { normalizePhone } from '@line-crm/shared';
import { normalizePhoneSearch, normalizedPhoneSql } from './phone-sql.js';

it('保存済みの全角・区切り・空白を、検索でも共通関数と同じ数字へ整える', () => {
  const db = new Database(':memory:');
  try {
    const statement = db.prepare(`SELECT ${normalizedPhoneSql} AS phone FROM (SELECT ? AS customer_phone)`);
    for (const input of ['０９０－００００－５６７８', '(03) 0000-5678', '090\t0000\n5678', '090\u00a00000\u20095678', '090ー0000―5678', '⓪⑨⓪⓪⓪⓪⓪⑤⑥⑦⑧', '𝟘𝟡𝟘𝟘𝟘𝟘𝟘𝟝𝟞𝟟𝟠']) {
      expect(statement.get(input)).toEqual({ phone: normalizePhone(input) });
    }
  } finally {
    db.close();
  }
});

it.each(['+81 90 0000 5678', '＋８１ ９０ ００００ ５６７８', '090-0000-5678'])('完全な電話検索を同じ保存済みの番号と照合する: %s', query => {
  const db = new Database(':memory:');
  try {
    expect(db.prepare(`SELECT 1 AS found FROM (SELECT '09000005678' AS customer_phone) WHERE ${normalizedPhoneSql}=?`).get(normalizePhoneSearch(query))).toEqual({found: 1});
  } finally { db.close(); }
});
