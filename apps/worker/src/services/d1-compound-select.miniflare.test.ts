/*
 * UNION でつなぐ問い合わせを、本物の D1（workerd）と同じ上限で流す。
 * better-sqlite3 は500個までつなげるので、上限を超える文は手元の試験だけでは見つからない。
 */
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { SegmentCondition } from '@line-crm/shared';
import { D1_MAX_COMPOUND_SELECT_TERMS, selectCompoundParts } from '@line-crm/db/src/compound-select.js';
import { findMediaReferences } from '../features/media/media-reference-guard.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { validateConditionReferences } from './segment-condition-owner.js';

const KEY = 'photo-1.png';
const schema = (() => {
  const source = createTestD1();
  const rows = source.raw.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
    ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, rowid`).all() as Array<{ sql: string }>;
  source.raw.close();
  return rows.map((row) => row.sql);
})();

let mf: Miniflare;
let db: D1Database;
beforeAll(async () => {
  mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'] });
  db = await mf.getD1Database('DB') as unknown as D1Database;
  for (let at = 0; at < schema.length; at += 200) await db.batch(schema.slice(at, at + 200).map((sql) => db.prepare(sql)));
  await db.batch([
    `INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c1','店','t','s'),('b','c2','別店','t','s')`,
    `INSERT INTO auto_replies(id,keyword,response_content,line_account_id) VALUES('ar','写真','https://x.test/images/${KEY}','a'),('ar-b','写真','https://x.test/images/${KEY}','b')`,
    `INSERT INTO account_settings(id,line_account_id,key,value) VALUES('set','a','k','https://x.test/images/${KEY}')`,
    `INSERT INTO tags(id,name,line_account_id) VALUES('tag','タグ','a'),('tag-b','別店のタグ','b')`,
    `INSERT INTO scenarios(id,name,trigger_type,line_account_id) VALUES('sc','シナリオ','manual','a')`,
    `INSERT INTO forms(id,name) VALUES('form','フォーム')`,
    `INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id) VALUES('bc','配信','text','x','all','a')`,
  ].map((sql) => db.prepare(sql)));
}, 60_000);
afterAll(async () => { await mf.dispose(); });

const compound = (count: number) => Array.from({ length: count }, (_, at) => `SELECT ${at} AS value`).join(' UNION ALL ');
const search = (overrides: Partial<Parameters<typeof findMediaReferences>[1]> = {}) =>
  findMediaReferences(db, { tokens: [KEY], mediaId: null, accountId: 'a', includeCovered: true, ...overrides });

test('上限の値が、いまの D1 と合っている', async () => {
  expect((await db.prepare(compound(D1_MAX_COMPOUND_SELECT_TERMS)).all()).results).toHaveLength(D1_MAX_COMPOUND_SELECT_TERMS);
  await expect(db.prepare(compound(D1_MAX_COMPOUND_SELECT_TERMS + 1)).all()).rejects.toThrow('too many terms in compound SELECT');
});

test('1つだけで上限を超える部品は、D1 のエラーで全体が失敗する（読めた分も返さない）', async () => {
  const small = { sql: 'SELECT 1 AS value' };
  const manyBinds = { sql: `SELECT ${Array.from({ length: 101 }, () => '?').join('+')} AS value`, binds: Array.from({ length: 101 }, () => 1) };
  const tooLong = { sql: `SELECT length('${'x'.repeat(100_001)}') AS value` };
  await expect(selectCompoundParts(db, [small, manyBinds])).rejects.toThrow('D1_ERROR');
  await expect(selectCompoundParts(db, [small, tooLong])).rejects.toThrow('D1_ERROR');
  expect(await selectCompoundParts(db, [small, small])).toHaveLength(2);
});

describe('画像の使用先', () => {
  test.each([true, false])('全部の使用元を読み、初めの方と最後の使用元の両方で見つける（台帳の列も見る=%s）', async (includeCovered) => {
    const found = await search({ includeCovered });
    expect(found.skippedTables).toEqual([]);
    expect(found.usages.map((usage) => [usage.refKind, usage.refId, usage.state])).toEqual([
      ['auto_reply', 'ar', 'available'], ['auto_reply', 'ar-b', 'unavailable'], ['line_account', 'set', 'available'],
    ]);
    expect(await search({ includeCovered, tokens: ['unused.png'] })).toEqual({ usages: [], skippedTables: [] });
  });

  /** 使用元の表を無くす。作り直す文があれば、列の足りない表に置き換える。 */
  async function without(table: string, replacement: string | null, body: () => Promise<void>): Promise<void> {
    const original = (await db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").bind(table).first<{ sql: string }>())!.sql;
    const rows = (await db.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>()).results;
    await db.prepare(`DROP TABLE ${table}`).run();
    if (replacement) await db.prepare(replacement).run();
    try { await body(); } finally {
      if (replacement) await db.prepare(`DROP TABLE ${table}`).run();
      await db.prepare(original).run();
      for (const row of rows) {
        const columns = Object.keys(row);
        await db.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).bind(...Object.values(row)).run();
      }
    }
  }
  const noValue = 'CREATE TABLE account_settings(id TEXT, line_account_id TEXT)';

  test('表が無い時は使用元ごとに読み、読めなかった表を残す', async () => {
    await without('recipes', null, async () => {
      const found = await search();
      expect(found.skippedTables).toEqual(['recipes']);
      expect(found.usages).toHaveLength(3);
    });
  });

  test('ほかの理由で1つでも読めない時は、使用元ごとに読む時も含めて全体を失敗にする', async () => {
    await without('account_settings', noValue, async () => {
      await expect(search()).rejects.toThrow('no such column');
      await without('recipes', null, async () => { await expect(search()).rejects.toThrow('no such column'); });
    });
    expect((await search()).usages).toHaveLength(3);
  });
});

describe('条件の参照', () => {
  const condition = (tag: string): SegmentCondition => ({ operator: 'AND', rules: [
    { type: 'tag_exists', value: tag }, { type: 'scenario_subscribed', value: 'sc' }, { type: 'form_answered', value: 'form' },
    { type: 'broadcast_link_clicked', value: { broadcastId: 'bc', clicked: true } }, { type: 'member_tier', value: 'tier' },
    { type: 'support_mark', value: { markIds: ['mark'], exclude: false } }, { type: 'friend_field', value: { fieldId: 'field', op: 'exists' } },
  ] as SegmentCondition['rules'] });

  test('7種類を混ぜても確かめられ、種類の順に最初の問題を返す', async () => {
    expect(await validateConditionReferences(db, 'a', condition('tag-b'))).toMatchObject({ ok: false, kind: 'tag', reason: 'cross_account', ids: ['tag-b'] });
    // 後ろの文に入る種類まで読めている（タグは通り、次の会員ランクが見つからない）。
    expect(await validateConditionReferences(db, 'a', condition('tag'))).toMatchObject({ ok: false, kind: 'member_tier', reason: 'missing', ids: ['tier'] });
  });
});
