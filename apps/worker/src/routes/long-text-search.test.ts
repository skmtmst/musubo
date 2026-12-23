import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getTagRetroactiveMileagePreview } from '@line-crm/db';
import { DEFAULT_TENANT_ID, type SavedSearchCondition, type SegmentCondition } from '@line-crm/shared';
import { compileSavedSearch } from '../services/saved-search-filter.js';
import { buildSegmentQuery, matchesCondition } from '../services/segment-query.js';
import { limitD1Patterns } from '../test-utils/d1-pattern-limit.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { friends } from './friends.js';

/** D1 と同じ50バイトの上限を付けた DB で、長い言葉と記号の検索が正しい人に当たるかを見る。 */
const LONG = '日本語で十七文字を超える長い言葉のお客様';
let fixture: SqliteD1;
beforeEach(() => {
  fixture = createTestD1();
  fixture.raw.prepare('INSERT OR IGNORE INTO tenants(id,name) VALUES(?,?)').run(DEFAULT_TENANT_ID, '統括');
  fixture.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','店','c','s','t',?)").run(DEFAULT_TENANT_ID);
  fixture.raw.prepare("INSERT INTO friend_fields(id,name,field_key,type) VALUES('field','メモ欄','memo','text')").run();
  const people: [string, string | null][] = [['long', `VIP ${LONG}です`], ['upper', 'ABC 50%引き'], ['lower', 'xabcx 50円引き a_b'], ['other', 'axb'], ['none', null]];
  for (const [id, value] of people) {
    insertFriend(fixture.raw, id, { display_name: value ?? '名無し', status_message: value, line_account_id: 'shop' });
    fixture.raw.prepare('INSERT INTO chats(id,friend_id,line_account_id,notes,created_at,updated_at) VALUES(?,?,?,?,\'n\',\'n\')').run(id, id, 'shop', value);
    if (value !== null) fixture.raw.prepare("INSERT INTO friend_field_values(friend_id,field_id,value) VALUES(?,'field',?)").run(id, value);
  }
  limitD1Patterns(fixture.raw);
});
afterEach(() => fixture.raw.close());

const words: [string, string[]][] = [[LONG, ['long']], ['abc', ['lower', 'upper']], ['50%', ['upper']], ['a_b', ['lower']]];
const ids = ['long', 'lower', 'none', 'other', 'upper'];

describe('配信の対象', () => {
  const rules: [string, (text: string) => SegmentCondition['rules'][number]][] = [
    ['名前', (text) => ({ type: 'name', value: { text, targets: ['display'] } })],
    ['メモ', (text) => ({ type: 'private_memo', value: text })],
    ['ステータスメッセージ', (text) => ({ type: 'status_message', value: text })],
    ['情報欄', (text) => ({ type: 'friend_field', value: { fieldId: 'field', op: 'contains', text } })],
  ];
  it.each(rules.flatMap(([label, rule]) => words.map(([word, expected]) => [label, word, rule(word), expected] as const)))('%s に「%s」を含む人を、数える時も1人ずつ見る時も同じにする', async (_label, _word, rule, expected) => {
    const condition: SegmentCondition = { operator: 'AND', rules: [rule] };
    const query = buildSegmentQuery(condition);
    const counted = await fixture.db.prepare(query.sql).bind(...query.bindings).all<{ id: string }>();
    expect(counted.results.map((row) => row.id).sort()).toEqual(expected);
    const matched = await Promise.all(ids.map(async (id) => await matchesCondition(fixture.db, id, condition) ? [id] : []));
    expect(matched.flat()).toEqual(expected);
  });

  it('含まない人に、値の無い人は今までどおり入れない', async () => {
    const query = buildSegmentQuery({ operator: 'AND', rules: [{ type: 'friend_field', value: { fieldId: 'field', op: 'not_contains', text: LONG } }] });
    const rows = await fixture.db.prepare(query.sql).bind(...query.bindings).all<{ id: string }>();
    expect(rows.results.map((row) => row.id).sort()).toEqual(['lower', 'other', 'upper']);
  });
});

describe('保存した検索', () => {
  const kinds: Partial<SavedSearchCondition>[] = [{ kind: 'name' }, { kind: 'status_message' }, { kind: 'memo' }, { kind: 'field', key: 'memo' }] as Partial<SavedSearchCondition>[];
  it.each(kinds.flatMap((kind) => words.map(([word, expected]) => [kind.kind, word, kind, expected] as const)))('%s に「%s」を含む人を返す', async (_kind, word, kind, expected) => {
    const compiled = compileSavedSearch({ all: [{ ...kind, op: 'contains', value: word } as SavedSearchCondition] });
    if (!compiled.ok) throw new Error(compiled.error);
    const rows = await fixture.db.prepare(`SELECT f.id FROM friends f WHERE ${compiled.value.sql}`).bind(...compiled.value.binds).all<{ id: string }>();
    expect(rows.results.map((row) => row.id).sort()).toEqual(expected);
  });
});

describe('見えない文字（NUL）の後ろにある言葉', () => {
  // LIKE は NUL で探すのをやめていた。今は後ろも探すので「含む」では増え、「含まない」では対象から外れる。
  beforeEach(() => {
    insertFriend(fixture.raw, 'nul', { display_name: '前\u0000後ろ', line_account_id: 'shop' });
    fixture.raw.prepare("INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('nul','field',?)").run('前\u0000後ろ');
  });
  const field = (op: 'contains' | 'not_contains'): SegmentCondition => ({ operator: 'AND', rules: [{ type: 'friend_field', value: { fieldId: 'field', op, text: '後ろ' } }] });

  it.each([
    ['名前に含む', { operator: 'AND', rules: [{ type: 'name', value: { text: '後ろ', targets: ['display'] } }] }, true],
    ['情報欄に含む', field('contains'), true],
    ['情報欄に含まない', field('not_contains'), false],
  ] as [string, SegmentCondition, boolean][])('配信の対象：%s', async (_label, condition, expected) => {
    const query = buildSegmentQuery(condition);
    const rows = await fixture.db.prepare(query.sql).bind(...query.bindings).all<{ id: string }>();
    expect(rows.results.some((row) => row.id === 'nul')).toBe(expected);
    expect(await matchesCondition(fixture.db, 'nul', condition)).toBe(expected);
  });

  it.each([['contains', true], ['not_contains', false]] as const)('保存した検索：%s', async (op, expected) => {
    const compiled = compileSavedSearch({ all: [{ kind: 'field', key: 'memo', op, value: '後ろ' } as SavedSearchCondition] });
    if (!compiled.ok) throw new Error(compiled.error);
    const rows = await fixture.db.prepare(`SELECT f.id FROM friends f WHERE ${compiled.value.sql}`).bind(...compiled.value.binds).all<{ id: string }>();
    expect(rows.results.some((row) => row.id === 'nul')).toBe(expected);
  });
});

it('友だち一覧は長い名前でも、同じ・先頭・単語の先頭・途中の順に並べる', async () => {
  for (const [id, name] of [['middle', `あ${LONG}`], ['word-wide', `様　${LONG}`], ['prefix', `${LONG}2`], ['exact', LONG]]) {
    insertFriend(fixture.raw, id!, { display_name: name, line_account_id: 'shop', created_at: `2026-02-0${id!.length % 9 + 1}T00:00:00.000` });
  }
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'owner', name: '担当', role: 'owner', tenantId: DEFAULT_TENANT_ID, readOnly: false } as never); await next(); });
  app.route('/', friends);
  const response = await app.request(`/api/friends?lineAccountId=shop&search=${encodeURIComponent(LONG)}`, {}, { DB: fixture.db } as Env['Bindings']);
  expect(response.status).toBe(200);
  const body = await response.json() as { data: { items: { id: string }[]; total: number } };
  const order = body.data.items.map((item) => item.id);
  expect(body.data.total).toBe(5);
  expect([order[0], order[1], order.slice(2, 4).sort(), order[4]]).toEqual(['exact', 'prefix', ['long', 'word-wide'], 'middle']);
});

it('タグのさかのぼり付与の下見は、ID が長くても紹介者へ渡し済みの人を外す', async () => {
  const [friend, referrer, tag] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  insertFriend(fixture.raw, friend, { line_account_id: 'shop' });
  insertFriend(fixture.raw, referrer, { line_account_id: 'shop' });
  fixture.raw.prepare("INSERT OR IGNORE INTO mileage_programs(id,code,name,created_at,updated_at) VALUES('default','default','既定','n','n')").run();
  fixture.raw.prepare("INSERT INTO tags(id,name,line_account_id) VALUES(?,'対象','shop')").run(tag);
  fixture.raw.prepare('INSERT INTO friend_tags(friend_id,tag_id) VALUES(?,?)').run(friend, tag);
  fixture.raw.prepare("INSERT INTO affiliates(id,name,code,commission_rate,friend_id) VALUES('aff','紹介者','A',0,?)").run(referrer);
  fixture.raw.prepare("INSERT INTO affiliate_links(id,affiliate_id,ref_code,created_at) VALUES('link','aff','ref','n')").run();
  fixture.raw.prepare("INSERT INTO ref_tracking(id,ref_code,friend_id,created_at) VALUES('track','ref',?,'2026-01-01T00:00:00.000')").run(friend);
  expect((await getTagRetroactiveMileagePreview(fixture.db, tag))?.referralTargetIds).toEqual([friend]);
  fixture.raw.prepare(`INSERT INTO mileage_ledger(id,program_id,beneficiary_friend_id,entry_type,status,amount,reason,source,idempotency_key,occurred_at,created_at)
    VALUES('grant','default',?,'grant','available',1,'r','tag_referral',?,'n','n')`).run(referrer, `tag-referral:referrer:friend:${referrer}:referred:friend:${friend}:tag:${tag}`);
  expect(await getTagRetroactiveMileagePreview(fixture.db, tag)).toMatchObject({ referralTargetIds: [], referralExcludedIds: [friend] });
});
