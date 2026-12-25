/** 保存の前に見せる「ランクのタグで動くもの」。実際に動くものだけを、店の範囲を守って返す。 */
import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureNenRankDefaults } from '@line-crm/db';
import { attachTagAndFireSideEffects, detachTagAndFireSideEffects } from '../features/friends/friend-tag-attach.js';
import { unhandledWorkerError } from '../lib/unhandled-error.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { nenRanks } from './nen-ranks.js';

const contract = vi.hoisted(() => ({ ended: false }));
vi.mock('../services/feature-enforcement.js', async (original) => {
  const actual = await original<typeof import('../services/feature-enforcement.js')>();
  return { ...actual, accountFeatureAvailability: async (...args: Parameters<typeof actual.accountFeatureAvailability>) => {
    const value = await actual.accountFeatureAvailability(...args);
    return contract.ended ? { ...value, effectiveEnabled: false, reason: 'contract_unavailable' as const } : value;
  } };
});

const SHOP = 'shop';
const OTHER = 'other';
const GOLD = 'nen-tag-member-rank-gold';
const DEFAULT_TENANT = '00000000-0000-4000-8000-000000000001';
let sql: Database.Database;
let db: D1Database;
const run = (text: string, ...args: unknown[]) => sql.prepare(text).run(...args);
const count = (text: string, ...args: unknown[]) => (sql.prepare(text).get(...args) as { n: number }).n;

function harness(staff: Record<string, unknown> = {}, database: D1Database = db) {
  const app = new Hono<any>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'staff-a', name: '担当者', role: 'owner', readOnly: false, permissionKeys: [], accountScope: 'all', ...staff });
    c.env = { DB: database };
    await next();
  });
  app.route('/', nenRanks);
  app.onError(unhandledWorkerError);
  return app;
}
async function look(options: {
  shop?: string;
  names?: string[];
  ranks?: Array<{ id?: string | null; name: string }>;
  rawQuery?: string;
  staff?: Record<string, unknown>;
  database?: D1Database;
} = {}) {
  const query = new URLSearchParams({ accountId: options.shop ?? SHOP });
  for (const rank of options.ranks ?? []) {
    query.append('rankId', rank.id ?? '');
    query.append('rankName', rank.name);
  }
  for (const name of options.names ?? []) query.append('rankName', name);
  const extra = options.rawQuery ? `&${options.rawQuery}` : '';
  const res = await harness(options.staff, options.database).request(`/api/nen/rank-settings/tag-uses?${query}${extra}`);
  return { status: res.status, body: await res.json() as any };
}
const uses = async (options: Parameters<typeof look>[0] = {}) => {
  const { status, body } = await look(options);
  expect(status).toBe(200);
  return (body.data.items as Array<{ kind: string; name: string | null }>).map((item) => `${item.kind}:${item.name ?? ''}`);
};

function scenario(id: string, options: { shop?: string | null; tag?: string; active?: number; published?: boolean } = {}) {
  run("INSERT INTO scenarios(id,name,trigger_type,is_active,line_account_id,current_published_version_id,allow_concurrent) VALUES(?,?,'manual',?,?,?,1)",
    id, id, options.active ?? 1, options.shop === undefined ? SHOP : options.shop, options.published === false ? null : `v-${id}`);
  run("INSERT INTO scenario_versions(id,scenario_id,version_number,status,published_at,created_at,updated_at) VALUES(?,?,1,?,'x','x','x')",
    `v-${id}`, id, options.published === false ? 'retired' : 'published');
  run("INSERT INTO scenario_triggers(id,scenario_id,kind,tag_id) VALUES(?,?,'tag_added',?)", `t-${id}`, id, options.tag ?? GOLD);
}
function automation(id: string, config: unknown, options: { shop?: string; status?: string; published?: string; type?: string; condition?: string } = {}) {
  run('INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES(?,?,?,?)', id, options.shop ?? SHOP, id, options.status ?? 'active');
  run("INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,trigger_config,condition_config) VALUES(?,?,1,?,?,?,?)",
    `v-${id}`, id, options.published ?? 'published', options.type ?? 'tag_change', JSON.stringify(config), options.condition ?? '{}');
  run('UPDATE automation_definitions SET current_published_version_id=? WHERE id=?', `v-${id}`, id);
}
const legacyAutomation = (id: string, conditions: string, shop: string | null = SHOP, active = 1) =>
  run("INSERT INTO automations(id,name,event_type,conditions,is_active,line_account_id) VALUES(?,?,'tag_change',?,?,?)", id, id, conditions, active, shop);
const webhook = (id: string, types: string[], shop = SHOP, active = 1, deleted: string | null = null) =>
  run("INSERT INTO outgoing_webhooks(id,name,url,event_types,is_active,line_account_id,deleted_at) VALUES(?,?,'https://hook.test',?,?,?,?)", id, id, JSON.stringify(types), active, shop, deleted);
function scoreRules(status: string, rules: Array<Record<string, unknown>>, shop = SHOP) {
  run('INSERT INTO action_score_rule_sets(id,line_account_id,status) VALUES(?,?,?)', `set-${shop}`, shop, status);
  run("INSERT INTO action_score_rule_versions(id,rule_set_id,version_number,status,rules_json) VALUES(?,?,1,'published',?)", `sv-${shop}`, `set-${shop}`,
    JSON.stringify(rules.map((rule, index) => ({ id: `rule-${index}`, sameSourceEventOnce: true, eventType: 'tag_change', source: null, operation: 'delta', value: 1, frequency: { kind: 'unlimited', limit: 1 }, enabled: true, validFrom: null, validUntil: null, ...rule }))));
  run('UPDATE action_score_rule_sets SET current_published_version_id=? WHERE id=?', `sv-${shop}`, `set-${shop}`);
}
const mileRule = (id: string, options: { shop?: string | null; active?: number; event?: string; until?: string | null } = {}) =>
  run("INSERT INTO mileage_rules(id,program_id,name,event_type,amount,line_account_id,is_active,valid_until,created_at,updated_at) VALUES(?,'default',?,?,1,?,?,?,'x','x')",
    id, id, options.event ?? 'tag_added', options.shop === undefined ? SHOP : options.shop, options.active ?? 1, options.until ?? null);
const goal = (id: string, options: { shop?: string | null; status?: string; event?: string; tenant?: string | null } = {}) =>
  run('INSERT INTO conversion_points(id,name,event_type,status,line_account_id,tenant_id) VALUES(?,?,?,?,?,?)',
    id, id, options.event ?? 'tag_added', options.status ?? 'active', options.shop === undefined ? SHOP : options.shop, options.tenant ?? null);

beforeEach(async () => {
  ({ raw: sql, db } = createTestD1());
  run("INSERT OR IGNORE INTO tenants(id,name) VALUES(?,'既定'),('tenant-b','別の統括')", DEFAULT_TENANT);
  for (const [id, tenant] of [[SHOP, DEFAULT_TENANT], [OTHER, DEFAULT_TENANT], ['shop-b', 'tenant-b']]) {
    run("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES(?,?,?,'t','s',?)", id, id, id, tenant);
    await ensureNenRankDefaults(db, id!);
  }
  for (const [id, name] of [['basic', 'レギュラー'], ['silver', 'シルバー'], ['gold', 'ゴールド'], ['platinum', 'プラチナ']]) {
    run('INSERT INTO tags(id,name) VALUES(?,?)', `nen-tag-member-rank-${id}`, `[会員] ランク：${name}`);
  }
  run("INSERT INTO tags(id,name) VALUES('unrelated','関係ないタグ')");
  run("INSERT OR IGNORE INTO mileage_programs(id,name,created_at,updated_at) VALUES('default','マイル','x','x')");
});
afterEach(() => { contract.ended = false; vi.unstubAllGlobals(); sql.close(); });

describe('動くものだけを出す', () => {
  it('何も無ければ0件と返す', async () => {
    expect((await look()).body.data).toEqual({ items: [], total: 0 });
  });

  it('LINEが届き得るものから順に、先頭5件と本当の総数を返す', async () => {
    goal('成果'); mileRule('マイル'); scoreRules('published', [{ name: 'スコア' }]); webhook('連携', ['tag_change']);
    legacyAutomation('古い自動化', '{}'); automation('自動化', { tagId: GOLD, action: 'add' }); scenario('シナリオ');
    const { body } = await look();
    expect(body.data.items.map((item: { kind: string; name: string }) => [item.kind, item.name])).toEqual([
      ['scenario', 'シナリオ'], ['automation', '自動化'], ['automation', '古い自動化'], ['webhook', '連携'], ['score', 'スコア'],
    ]);
    expect(body.data.total).toBe(7);
  });

  it('シナリオは、止まっているもの・公開していないもの・別のタグのものを出さない', async () => {
    scenario('公開を終えた'); run("UPDATE scenario_versions SET status='retired' WHERE scenario_id='公開を終えた'");
    scenario('止めた', { active: 0 }); scenario('下書き', { published: false }); scenario('別のタグ', { tag: 'unrelated' });
    expect(await uses()).toEqual([]);
  });

  it('自動化は、付く時・外れる時・どのタグでも動くものを出し、止めたもの・下書き・壊れたもの・別のタグのものを出さない', async () => {
    automation('外れる時', { tagId: GOLD, action: 'remove' });
    automation('どのタグでも', {});
    automation('対応の印', { event: 'condition_matched' }, { type: 'support_mark_change' });
    automation('止めた', {}, { status: 'stopped' });
    automation('下書き', {}, { published: 'draft' });
    automation('壊れたきっかけ', { unknown: 'x' });
    automation('壊れた条件', {}, { condition: '[]' });
    automation('別のタグ', { tagId: 'unrelated' });
    expect((await uses()).sort()).toEqual(['automation:どのタグでも', 'automation:外れる時', 'automation:対応の印'].sort());
  });

  it('ランクがまだ無い店でも、どのタグが付いても動くものを出す', async () => {
    run('DELETE FROM nen_rank_settings WHERE line_account_id=?', SHOP);
    automation('付けば動く', { action: 'add' });
    expect(await uses()).toEqual(['automation:付けば動く']);
  });

  it('古い自動化も、条件に合うものだけを出す', async () => {
    legacyAutomation('ゴールド', JSON.stringify({ tag_id: GOLD })); legacyAutomation('別のタグ', '{"tag_id":"unrelated"}');
    legacyAutomation('止めた', '{}', SHOP, 0); legacyAutomation('壊れた', '{'); legacyAutomation('店なし', '{}', null);
    expect(await uses()).toEqual(['automation:ゴールド']);
  });

  it('外部連携は、すべての出来事を受けるものも出し、止めたもの・ごみ箱のものを出さない', async () => {
    webhook('すべて', ['*']); webhook('別の出来事', ['friend_add']); webhook('止めた', ['tag_change'], SHOP, 0); webhook('消した', ['tag_change'], SHOP, 1, 'x');
    expect(await uses()).toEqual(['webhook:すべて']);
  });

  it('スコアは、いま適用されるルールだけを出す', async () => {
    scoreRules('published', [
      { name: '動く' }, { name: '無効', enabled: false }, { name: '別の出来事', eventType: 'friend_add' }, { name: '別の元', source: 'form' },
      { name: '期限切れ', validUntil: '2020-01-01T00:00:00Z' }, { name: '対象ごと', frequency: { kind: 'per_subject', limit: 1 } }, { name: 'その後ろ' },
    ]);
    run("INSERT INTO scoring_rules(id,name,event_type,score_value) VALUES('old','古い','tag_change',1)");
    expect(await uses()).toEqual(['score:動く']);
  });

  it('止めたスコアは、古いルールへ戻さない', async () => {
    scoreRules('stopped', [{ name: '止めた' }]);
    run("INSERT INTO scoring_rules(id,name,event_type,score_value) VALUES('old','古い','tag_change',1)");
    expect(await uses()).toEqual([]);
  });

  it('店の区別が無い古いスコアは、名前も本数も出さずに1件とする', async () => {
    run("INSERT INTO scoring_rules(id,name,event_type,score_value) VALUES('o1','ほかの店の名前','tag_change',1),('o2','もう1つ','tag_change',1)");
    const { body } = await look();
    expect(body.data).toEqual({ items: [{ kind: 'score', id: null, name: null }], total: 1 });
  });

  it('マイルは、タグ自身の設定とルールを出し、止めたもの・期限切れ・別の出来事を出さない', async () => {
    run('UPDATE tags SET mileage_reward=5 WHERE id=?', GOLD);
    run("UPDATE tags SET mileage_reward=5 WHERE id='unrelated'");
    mileRule('ルール'); mileRule('止めた', { active: 0 }); mileRule('期限切れ', { until: '2020-01-01' }); mileRule('別の出来事', { event: 'friend_add' });
    expect(await uses()).toEqual(['mileage:[会員] ランク：ゴールド', 'mileage:ルール']);
  });

  it('ECがマイルを持つ店では、マイルを出さない', async () => {
    mileRule('ルール');
    run("INSERT INTO ec_connectors(id,line_account_id,provider,shop_domain,status,event_types_json,created_at,updated_at) VALUES('ec',?,'ec_cube','shop.test','connected','[]','x','x')", SHOP);
    expect(await uses()).toEqual([]);
  });

  it('成果は、数えている地点だけを出す', async () => {
    goal('数える'); goal('止めた', { status: 'stopped' }); goal('下書き', { status: 'draft' }); goal('別の出来事', { event: 'url_reach' });
    expect(await uses()).toEqual(['conversion:数える']);
  });

  it('まだタグが無いランクは、同じ名前の共通タグで動くものを出す', async () => {
    run("INSERT INTO tags(id,name) VALUES('vip','[会員] ランク：VIP')");
    scenario('VIPの案内', { tag: 'vip' });
    expect(await uses()).toEqual([]);
    expect(await uses({ names: ['VIP'] })).toEqual(['scenario:VIPの案内']);
  });

  it('指しているタグが消えたランクも、保存で使われる同じ名前の共通タグで調べる', async () => {
    run("UPDATE nen_rank_settings SET tag_id='missing' WHERE line_account_id=? AND rank_key='gold'", SHOP);
    scenario('ゴールドの案内');
    expect(await uses()).toEqual(['scenario:ゴールドの案内']);
  });

  it('新しいランク名とタグが無いランクでも、共通タグが外れる時に動く自動化を出す', async () => {
    run("INSERT INTO tags(id,name) VALUES('vip','[会員] ランク：VIP'),('dia','[会員] ランク：ダイヤ')");
    run("INSERT INTO nen_rank_settings(id,line_account_id,rank_key,name,annual_threshold_yen,mile_rate_percent,tag_id,sort_order,created_at,updated_at) VALUES('r-vip',?,'vip','VIP',200000,4,NULL,4,'x','x')", SHOP);
    automation('VIP離脱の案内', { tagId: 'vip', action: 'remove' });
    automation('ダイヤ離脱の案内', { tagId: 'dia', action: 'remove' });
    expect((await uses({ names: ['ダイヤ'] })).sort()).toEqual(['automation:VIP離脱の案内', 'automation:ダイヤ離脱の案内'].sort());
    expect((await uses({ ranks: [{ id: 'r-vip', name: 'VIP' }, { id: null, name: 'ダイヤ' }] })).sort()).toEqual(
      ['automation:VIP離脱の案内', 'automation:ダイヤ離脱の案内'].sort(),
    );
  });

  it('タグが実在する行は、同じ名前の別の共通タグを探さない', async () => {
    run("INSERT INTO tags(id,name) VALUES('custom-gold','専用ゴールド'),('vip','[会員] ランク：VIP')");
    const gold = sql.prepare("SELECT id FROM nen_rank_settings WHERE line_account_id=? AND rank_key='gold'").get(SHOP) as { id: string };
    run('UPDATE nen_rank_settings SET tag_id=? WHERE id=?', 'custom-gold', gold.id);
    scenario('専用タグの案内', { tag: 'custom-gold' });
    scenario('共通ゴールドの案内', { tag: GOLD });
    scenario('共通VIPの案内', { tag: 'vip' });
    expect(await uses()).toEqual(['scenario:専用タグの案内']);
    expect(await uses({ ranks: [{ id: gold.id, name: 'VIP' }] })).toEqual(['scenario:専用タグの案内']);
  });

  it('タグが無い行の名前を変えている時は、新しい名前の共通タグで調べる', async () => {
    run("INSERT INTO tags(id,name) VALUES('vip','[会員] ランク：VIP'),('royal','[会員] ランク：ロイヤル')");
    const gold = sql.prepare("SELECT id FROM nen_rank_settings WHERE line_account_id=? AND rank_key='gold'").get(SHOP) as { id: string };
    const silver = sql.prepare("SELECT id FROM nen_rank_settings WHERE line_account_id=? AND rank_key='silver'").get(SHOP) as { id: string };
    run("UPDATE nen_rank_settings SET tag_id='missing' WHERE id=?", gold.id);
    run('UPDATE nen_rank_settings SET tag_id=NULL WHERE id=?', silver.id);
    scenario('ゴールドの案内', { tag: GOLD });
    scenario('シルバーの案内', { tag: 'nen-tag-member-rank-silver' });
    scenario('VIPの案内', { tag: 'vip' });
    automation('ロイヤル離脱の案内', { tagId: 'royal', action: 'remove' });
    expect(await uses({ ranks: [{ id: gold.id, name: 'VIP' }, { id: silver.id, name: 'ロイヤル' }] })).toEqual([
      'scenario:VIPの案内',
      'automation:ロイヤル離脱の案内',
    ]);
  });
});

describe('店の範囲', () => {
  it('同じ共通タグでも、ほかの店のものは名前も件数も出さない', async () => {
    scenario('ほかの店のシナリオ', { shop: OTHER }); automation('ほかの店の自動化', {}, { shop: OTHER }); legacyAutomation('ほかの店の古い自動化', '{}', OTHER);
    webhook('ほかの店の連携', ['*'], OTHER); scoreRules('published', [{ name: 'ほかの店のスコア' }], OTHER);
    mileRule('ほかの店のマイル', { shop: OTHER }); goal('ほかの店の成果', { shop: OTHER });
    expect((await look()).body.data).toEqual({ items: [], total: 0 });
    expect((await look({ shop: OTHER })).body.data.total).toBe(7);
  });

  it('店の指定が無いものは、既定の統括には名前を出し、別の統括には動くことだけを伝える', async () => {
    scenario('全店のシナリオ', { shop: null }); mileRule('全店のマイル', { shop: null }); goal('既定の成果', { shop: null }); goal('別統括の成果', { shop: null, tenant: 'tenant-b' });
    expect(await uses()).toEqual(['scenario:全店のシナリオ', 'mileage:全店のマイル', 'conversion:既定の成果']);
    const other = await look({ shop: 'shop-b', staff: { tenantId: 'tenant-b' } });
    expect(other.body.data).toEqual({ total: 3, items: ['scenario', 'mileage', 'conversion'].map((kind) => ({ kind, id: null, name: null })) });
  });

  it('見えない店・閲覧のみ・担当者は断る', async () => {
    expect((await look({ shop: 'shop-b' })).status).toBe(403);
    expect((await look({ staff: { readOnly: true } })).status).toBe(403);
    expect((await look({ staff: { role: 'staff' } })).status).toBe(403);
  });

  it('契約が切れた店では、設定は読めても、保存と同じくこの口は断る', async () => {
    contract.ended = true;
    expect((await harness().request(`/api/nen/rank-settings?accountId=${SHOP}`)).status).toBe(200);
    expect((await look()).status).toBe(403);
  });

  it('ランクの本数や文字数を超えた指定や不揃いな指定は断る', async () => {
    expect((await look({ names: Array.from({ length: 9 }, (_, index) => `R${index}`) })).status).toBe(400);
    expect((await look({ names: ['あ'.repeat(21)] })).status).toBe(400);
    expect((await look({ rawQuery: 'rankId=only-id' })).status).toBe(400);
    expect((await look({ ranks: [{ id: 'dup', name: 'A' }, { id: 'dup', name: 'B' }] })).status).toBe(400);
    expect((await look({ ranks: [{ id: 'a', name: '   ' }] })).status).toBe(400);
  });
});

describe('確かめられない時', () => {
  it.each(['scenarios', 'automation_definitions', 'automations', 'outgoing_webhooks', 'action_score_rule_sets', 'mileage_rules', 'conversion_points', 'nen_rank_settings'])(
    '%s だけ読めなくても、一部の一覧を返さず失敗にする', async (table) => {
      scenario('シナリオ');
      const broken = { ...db, prepare: (text: string) => {
        if (new RegExp(`FROM ${table}\\b`).test(text)) throw new Error('読めない');
        return db.prepare(text);
      } } as D1Database;
      const { status, body } = await look({ database: broken });
      expect(status).toBe(500);
      expect(body.data).toBeUndefined();
    });

  it('何も書き込まない', async () => {
    const writes: string[] = [];
    const watched = { ...db, prepare: (text: string) => { if (!/^\s*(SELECT|WITH)/i.test(text)) writes.push(text); return db.prepare(text); } } as D1Database;
    scenario('シナリオ'); mileRule('マイル');
    expect((await look({ database: watched, names: ['VIP'] })).status).toBe(200);
    expect(writes).toEqual([]);
  });
});

it('一覧に出たものは、タグの付く・外れるで実際に動く', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  run("INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('f','u',?,'友だち',1)", SHOP);
  scenario('シナリオ'); automation('付く時', { tagId: GOLD, action: 'add' }); automation('外れる時', { tagId: GOLD, action: 'remove' }); goal('成果');
  legacyAutomation('古い自動化', '{}'); scenario('出ないシナリオ', { shop: OTHER }); automation('出ない自動化', { tagId: 'unrelated' });
  expect(await uses()).toHaveLength(5);
  await attachTagAndFireSideEffects(db, 'f', GOLD);
  await detachTagAndFireSideEffects(db, 'f', GOLD);
  expect(sql.prepare('SELECT scenario_id FROM friend_scenarios').all()).toEqual([{ scenario_id: 'シナリオ' }]);
  expect(sql.prepare('SELECT automation_id FROM automation_runs ORDER BY rowid').all()).toEqual([{ automation_id: '付く時' }, { automation_id: '外れる時' }]);
  expect(count("SELECT COUNT(*) n FROM automation_logs WHERE automation_id='古い自動化'")).toBe(2);
  expect(count("SELECT COUNT(*) n FROM conversion_events WHERE conversion_point_id='成果'")).toBe(1);
});
