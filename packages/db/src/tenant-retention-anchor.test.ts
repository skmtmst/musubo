import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  getTenantRetention,
  markEndedMusuboRetentionAnchors,
  markExpiredTrialRetentionAnchors,
  requestTenantDataPurge,
  tenantDueForPurgeCondition,
  tenantDueForPurgeParams,
  tenantPurgeFinishedCondition,
} from './tenant-data-retention.js';
import { prepareTenantBillingUpdate, updateTenantBilling } from './tenant-billing.js';

/*
 * ★36-2 退会後の顧客データ削除の「起点」。
 *
 * 保存期限を数え始める時刻(retention_anchor_at)がずれると、削除が
 * 早すぎるか、いつまでも始まらないかのどちらかになる。解約の後にも
 * Stripeからは invoice.voided や期末の subscription.updated が届くので、
 * その度に起点が後ろへ動かないことまで確かめる。
 */

const packageRoot = join(import.meta.dirname, '..');

function asD1(sqlite: Database.Database): D1Database {
  function prepare(query: string): D1PreparedStatement {
    const statement = sqlite.prepare(query);
    const bound = (params: unknown[]): D1PreparedStatement => ({
      bind: (...next: unknown[]) => bound(next),
      async all<T>() {
        return { results: statement.all(...params) as T[], success: true, meta: {} };
      },
      async first<T>() {
        return (statement.get(...params) as T | undefined) ?? null;
      },
      async run<T>() {
        const result = statement.run(...params);
        return { success: true, meta: { changes: result.changes }, results: [] } as T;
      },
    } as unknown as D1PreparedStatement);
    return bound([]);
  }
  return {
    prepare,
    async batch<T>(statements: D1PreparedStatement[]) {
      return Promise.all(statements.map((statement) => statement.run())) as T;
    },
  } as unknown as D1Database;
}

describe('顧客データの保存起点', () => {
  let sqlite: Database.Database;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(join(packageRoot, 'bootstrap.sql'), 'utf8'));
    sqlite
      .prepare(`INSERT INTO tenants (id, name, plan_status) VALUES (?, ?, 'active')`)
      .run('t1', '統括 t1');
    db = asD1(sqlite);
  });

  it('解約が反映されると起点が入る', async () => {
    expect((await getTenantRetention(db, 't1'))?.retention_anchor_at).toBeNull();

    await updateTenantBilling(db, 't1', { plan_status: 'canceled' });

    const after = await getTenantRetention(db, 't1');
    expect(after?.plan_status).toBe('canceled');
    expect(after?.retention_anchor_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+09:00$/);
  });

  it('解約後に課金の更新が来ても起点は動かない', async () => {
    await updateTenantBilling(db, 't1', { plan_status: 'canceled' });
    const first = (await getTenantRetention(db, 't1'))?.retention_anchor_at;
    expect(first).not.toBeNull();

    // 期末の subscription.updated。plan_status は canceled のまま届く。
    await updateTenantBilling(db, 't1', {
      plan_status: 'canceled',
      current_period_ends_at: '2026-07-01T09:00:00.000+09:00',
    });
    // 請求の取り消しだけが届く場合。plan_status が入らない更新でも動かさない。
    await updateTenantBilling(db, 't1', { stripe_subscription_id: null });

    expect((await getTenantRetention(db, 't1'))?.retention_anchor_at).toBe(first);
  });

  it('契約が戻ると削除の予定が取り消される', async () => {
    await updateTenantBilling(db, 't1', { plan_status: 'canceled' });
    await requestTenantDataPurge(db, 't1');
    sqlite.prepare(`UPDATE tenants SET data_purged_at = ? WHERE id = ?`).run('2026-06-01T09:00:00.000+09:00', 't1');

    await updateTenantBilling(db, 't1', { plan_status: 'active' });

    const after = await getTenantRetention(db, 't1');
    expect(after?.retention_anchor_at).toBeNull();
    expect(after?.purge_requested_at).toBeNull();
    expect(after?.data_purged_at).toBeNull();
  });

  it('無料体験が終わった統括には、体験終了の時刻が起点として入る', async () => {
    sqlite
      .prepare(`UPDATE tenants SET plan_status = 'trialing', trial_ends_at = ? WHERE id = ?`)
      .run('2026-03-01T09:00:00.000+09:00', 't1');

    const anchored = await markExpiredTrialRetentionAnchors(db, '2026-06-01T09:00:00.000+09:00');

    expect(anchored).toBe(1);
    expect((await getTenantRetention(db, 't1'))?.retention_anchor_at).toBe(
      '2026-03-01T09:00:00.000+09:00',
    );
  });

  it('musubo の契約行がある統括には旧体験の終了を保存起点にしない', async () => {
    sqlite
      .prepare(`UPDATE tenants SET plan_status = 'trialing', trial_ends_at = ? WHERE id = ?`)
      .run('2026-03-01T09:00:00.000+09:00', 't1');
    sqlite.prepare(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, created_at, updated_at)
      VALUES ('t1', '{}', 'month', 'trialing', '2026-02-01', '2026-02-01')`).run();

    expect(await markExpiredTrialRetentionAnchors(db, '2026-06-01T09:00:00.000+09:00')).toBe(0);
    sqlite.prepare(`UPDATE musubo_tenant_billing SET status = 'ended' WHERE tenant_id = 't1'`).run();
    expect(await markExpiredTrialRetentionAnchors(db, '2026-06-01T09:00:00.000+09:00')).toBe(0);
  });

  it('旧プランの契約の書き込みは、musubo へ移った統括（新料金の印か musubo の契約の行がある）には効かない', async () => {
    sqlite.prepare(`INSERT INTO tenants (id, name, plan_key, plan_status) VALUES ('t2', '統括 t2', 'musubo', 'exempt')`).run();
    sqlite.prepare(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, created_at, updated_at)
      VALUES ('t1', '{}', 'month', 'ended', '2026-02-01', '2026-02-01')`).run();
    for (const id of ['t1', 't2']) {
      await updateTenantBilling(db, id, { plan_key: 'standard', plan_status: 'canceled' });
      await updateTenantBilling(db, id, { stripe_subscription_id: 'sub_legacy', current_period_ends_at: '2026-07-01' });
      const row = sqlite.prepare(`SELECT plan_status, retention_anchor_at, stripe_subscription_id FROM tenants WHERE id = ?`).get(id);
      expect(row, id).toEqual({ plan_status: id === 't1' ? 'active' : 'exempt', retention_anchor_at: null, stripe_subscription_id: null });
    }
    // 顧客番号だけの書き込み（申込の顧客の紐づけ）は、musubo の統括にも効く。
    const claim = prepareTenantBillingUpdate(db, 't2', { stripe_customer_id: 'cus_1' });
    await claim?.run();
    expect(sqlite.prepare(`SELECT stripe_customer_id FROM tenants WHERE id = 't2'`).get()).toEqual({ stripe_customer_id: 'cus_1' });
  });

  it('無料体験の途中では起点を入れない', async () => {
    sqlite
      .prepare(`UPDATE tenants SET plan_status = 'trialing', trial_ends_at = ? WHERE id = ?`)
      .run('2026-07-01T09:00:00.000+09:00', 't1');

    const anchored = await markExpiredTrialRetentionAnchors(db, '2026-06-01T09:00:00.000+09:00');

    expect(anchored).toBe(0);
    expect((await getTenantRetention(db, 't1'))?.retention_anchor_at).toBeNull();
  });
});

describe('今消してよい統括か（消す対象の取り出しと、削除の1文ごとの確かめで使う式）', () => {
  const NOW = '2026-06-01T09:00:00.000+09:00';
  const OLD = '2026-01-01T09:00:00.000+09:00';
  // [名前, plan_status, trial_ends_at, musubo の契約の状態, 消してよいか]。どれも保存期限は過ぎている。
  const rows: Array<[string, string, string | null, string | null, boolean]> = [
    ['解約して期限切れ', 'canceled', null, null, true],
    ['無料体験が終わって期限切れ', 'trialing', OLD, null, true],
    ['契約中', 'active', null, null, false],
    ['免除', 'exempt', null, null, false],
    ['musubo 終了後の免除', 'exempt', null, 'ended', true],
    ['旧契約中のまま終了行が残る', 'active', null, 'ended', false],
    ['旧猶予中のまま終了行が残る', 'past_due', null, 'ended', false],
    ['musubo の契約中', 'exempt', null, 'active', false],
    ['musubo の猶予中', 'exempt', null, 'past_due', false],
    ['旧プランは解約だが musubo の契約が無料期間中', 'canceled', null, 'trialing', false],
    ['旧プランは解約だが musubo の契約が最初の店を待つ', 'canceled', null, 'awaiting_first_line', false],
    ['旧プランは解約だが musubo の契約が支払い中', 'canceled', null, 'active', false],
    ['旧プランは解約だが musubo の契約が支払い待ち', 'canceled', null, 'past_due', false],
    ['旧プランの無料体験は終わったが musubo の契約が無料期間中', 'trialing', OLD, 'trialing', false],
    ['musubo の契約も終わって期限切れ', 'canceled', null, 'ended', true],
  ];

  it.each(rows)('%s', (_name, planStatus, trialEndsAt, contract, due) => {
    const sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(join(packageRoot, 'bootstrap.sql'), 'utf8'));
    sqlite.prepare(`INSERT INTO tenants (id, name, plan_status, trial_ends_at, retention_anchor_at) VALUES ('t', '統括', ?, ?, ?)`)
      .run(planStatus, trialEndsAt, OLD);
    if (contract) {
      sqlite.prepare(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, created_at, updated_at)
        VALUES ('t', '{}', 'month', ?, ?, ?)`).run(contract, OLD, OLD);
    }
    const hit = sqlite.prepare(`SELECT id FROM tenants t WHERE ${tenantDueForPurgeCondition('t')}`).all(...tenantDueForPurgeParams(NOW));
    expect(hit.length).toBe(due ? 1 : 0);
  });
});

describe('消し終えて契約にも戻っていない統括か（共有の行を残すか・残りの片付けで使う式）', () => {
  const MARK = '2026-06-01T09:00:00.000+09:00';
  // [名前, plan_status, trial_ends_at, data_purged_at, musubo の契約の状態, 消し終えた扱いか]
  const rows: Array<[string, string, string | null, string | null, string | null, boolean]> = [
    ['解約して消し終えた', 'canceled', null, MARK, null, true],
    ['無料体験が終わって消し終えた', 'trialing', '2026-03-01T09:00:00.000+09:00', MARK, null, true],
    ['解約したがまだ消していない', 'canceled', null, null, null, false],
    ['印が残ったまま契約中', 'active', null, MARK, null, false],
    ['印が残ったまま支払い待ち', 'past_due', null, MARK, null, false],
    ['印が残ったまま免除', 'exempt', null, MARK, null, false],
    ['印が残ったまま、印の後に無料体験を始めた', 'trialing', '2026-09-01T09:00:00.000+09:00', MARK, null, false],
    ['印が残ったまま、体験の終わりが読めない', 'trialing', 'not-a-date', MARK, null, false],
    ['印が残ったまま musubo の契約が無料期間中', 'canceled', null, MARK, 'trialing', false],
    ['印が残ったまま musubo の契約が最初の店を待つ', 'canceled', null, MARK, 'awaiting_first_line', false],
    ['印が残ったまま musubo の契約が支払い中', 'canceled', null, MARK, 'active', false],
    ['musubo 終了後の免除で消し終えた', 'exempt', null, MARK, 'ended', true],
    ['musubo の契約が終わって消し終えた', 'canceled', null, MARK, 'ended', true],
  ];

  it.each(rows)('%s', (_name, planStatus, trialEndsAt, purgedAt, contract, finished) => {
    const sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(join(packageRoot, 'bootstrap.sql'), 'utf8'));
    sqlite.prepare(`INSERT INTO tenants (id, name, plan_status, trial_ends_at, data_purged_at) VALUES ('t', '統括', ?, ?, ?)`)
      .run(planStatus, trialEndsAt, purgedAt);
    if (contract) {
      sqlite.prepare(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, created_at, updated_at)
        VALUES ('t', '{}', 'month', ?, ?, ?)`).run(contract, MARK, MARK);
    }
    const hit = sqlite.prepare(`SELECT id FROM tenants t WHERE ${tenantPurgeFinishedCondition('t')}`).all();
    expect(hit.length).toBe(finished ? 1 : 0);
  });
});

it('保存期限の瞬間までは残し、再開した契約は削除の直前でも残す', () => {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(packageRoot, 'bootstrap.sql'), 'utf8'));
  sqlite.exec(`INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES ('t','会社','exempt','2027-01-01T00:00:00+09:00');
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES ('t','{}','month','ended','2027-01-01','2027-01-01')`);
  const query = sqlite.prepare(`SELECT id FROM tenants WHERE ${tenantDueForPurgeCondition()}`);
  for (const now of ['2027-03-31T23:59:59.999+09:00','2027-04-01T00:00:00.000+09:00']) {
    expect(query.all(...tenantDueForPurgeParams(now))).toEqual([]);
  }
  const now = '2027-04-01T00:00:00.001+09:00';
  expect(query.all(...tenantDueForPurgeParams(now))).toHaveLength(1);
  sqlite.exec("UPDATE musubo_tenant_billing SET status='active'");
  const deletion = sqlite.prepare(`DELETE FROM tenants WHERE id='t' AND ${tenantDueForPurgeCondition()}`);
  expect(deletion.run(...tenantDueForPurgeParams(now)).changes).toBe(0);
  sqlite.exec("UPDATE musubo_tenant_billing SET status='ended'; UPDATE tenants SET retention_anchor_at='2027-03-01T00:00:00+09:00'");
  expect(query.all(...tenantDueForPurgeParams(now))).toEqual([]);
  expect(query.all(...tenantDueForPurgeParams('2027-06-01T00:00:00+09:00'))).toHaveLength(1);
  sqlite.close();
});

it('終了した musubo の会社だけ保護された配信本文を空にでき、再開後は許可が残っていても拒否する', () => {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(packageRoot, 'bootstrap.sql'), 'utf8'));
  sqlite.exec(`INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES ('t','会社','exempt','2000-01-01T00:00:00+09:00');
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES ('t','{}','month','ended','2000-01-01','2000-01-01');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES ('a','t','c','店','token','secret');
    INSERT INTO broadcasts(id,title,message_type,message_content,line_account_id) VALUES ('b','配信','text','個人本文','a');
    INSERT INTO broadcast_ab_tests(broadcast_id,test_ratio_pct,decide_after_minutes,status) VALUES ('b',10,60,'testing');
    INSERT INTO tenant_purge_guard(tenant_id,table_name) VALUES ('t','broadcasts')`);
  sqlite.exec("UPDATE musubo_tenant_billing SET status='active'");
  expect(() => sqlite.exec("UPDATE broadcasts SET message_content='' WHERE id='b'")).toThrow();
  sqlite.exec("UPDATE musubo_tenant_billing SET status='ended'");
  expect(() => sqlite.exec("UPDATE broadcasts SET message_content='' WHERE id='b'")).not.toThrow();
  expect(sqlite.prepare("SELECT message_content FROM broadcasts WHERE id='b'").get()).toEqual({ message_content: '' });
  sqlite.close();
});

it.each([
  [null,'2026-01-01',true],['bad','2026-01-01',true],['2025-01-01','2026-01-01',true],
  ['2026-01-01T00:00:00+09:00','2025-12-31T15:00:00Z',false],
  [null,null,true],[null,'bad',true],['2026-01-02',null,false],['2026-01-02','bad',false],
])('終了済み起点を一度だけ補い正常な起点は残す: %s %s',async(anchor,ended,changes)=>{
  const sqlite=new Database(':memory:');
  sqlite.exec(readFileSync(join(packageRoot,'bootstrap.sql'),'utf8'));
  sqlite.prepare("INSERT INTO tenants(id,name,plan_status,retention_anchor_at,purge_requested_at) VALUES('t','会社','exempt',?,'2025-01-01')").run(anchor);
  sqlite.prepare(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,ended_at,created_at,updated_at)
    VALUES('t','{}','month','ended',?,'2025-01-01','2025-01-01')`).run(ended);
  const db=asD1(sqlite);
  expect(await markEndedMusuboRetentionAnchors(db,'2027-01-01T15:00:00Z')).toBe(changes?1:0);
  expect(await markEndedMusuboRetentionAnchors(db,'2027-01-02T15:00:00Z')).toBe(0);
  const expected=changes?'2027-01-02T00:00:00.000+09:00':anchor;
  expect(sqlite.prepare("SELECT retention_anchor_at,purge_requested_at FROM tenants WHERE id='t'").get())
    .toEqual({retention_anchor_at:expected,purge_requested_at:'2025-01-01'});
  sqlite.close();
});
it.each(['active','past_due','exempt','purged','resumed','pending'])('契約中・免除・削除済みの起点は補わない: %s',async state=>{
  const sqlite=new Database(':memory:');sqlite.exec(readFileSync(join(packageRoot,'bootstrap.sql'),'utf8'));
  sqlite.prepare("INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES('t','会社',?,?)")
    .run(['active','past_due'].includes(state)?state:'exempt',state==='purged'?'2026-01-01':null);
  if(state!=='exempt')sqlite.prepare(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES('t','{}','month',?,'2025-01-01','2025-01-01')`).run(state==='resumed'?'active':'ended');
  if(state==='pending')sqlite.exec(`INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('pending-line','t','pending','LINE','token','secret');
    UPDATE musubo_tenant_billing SET resumption_requested_at='2026-01-01',resumption_consented_at='2026-01-01',resumption_offer_json='{}',resumption_line_account_id='pending-line',resumption_friend_count=0,resumption_friend_measured_on='2026-01-01'`);
  expect(await markEndedMusuboRetentionAnchors(asD1(sqlite),'2027-01-01T00:00:00+09:00')).toBe(0);
  sqlite.close();
});

it('補完した起点から90日の瞬間まで保存する',async()=>{
  const sqlite=new Database(':memory:');sqlite.exec(readFileSync(join(packageRoot,'bootstrap.sql'),'utf8'));
  sqlite.exec(`INSERT INTO tenants(id,name,plan_status) VALUES('t','会社','exempt');
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,ended_at,created_at,updated_at)
    VALUES('t','{}','month','ended','2026-01-01','2026-01-01','2026-01-01')`);
  await markEndedMusuboRetentionAnchors(asD1(sqlite),'2027-01-02T00:00:00+09:00');
  const query=sqlite.prepare(`SELECT id FROM tenants WHERE ${tenantDueForPurgeCondition()}`);
  expect(query.all(...tenantDueForPurgeParams('2027-04-01T23:59:59.999+09:00'))).toEqual([]);
  expect(query.all(...tenantDueForPurgeParams('2027-04-02T00:00:00.000+09:00'))).toEqual([]);
  expect(query.all(...tenantDueForPurgeParams('2027-04-02T00:00:00.001+09:00'))).toHaveLength(1);
  sqlite.close();
});

it.each(['exempt','canceled','trialing'])('旧プランの状態によらず終了したmusuboの起点を補う: %s',async status=>{
  const sqlite=new Database(':memory:');sqlite.exec(readFileSync(join(packageRoot,'bootstrap.sql'),'utf8'));
  sqlite.prepare("INSERT INTO tenants(id,name,plan_status,trial_ends_at) VALUES('t','会社',?,'2025-01-01')").run(status);
  sqlite.exec(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,ended_at,created_at,updated_at)
    VALUES('t','{}','month','ended','2026-01-01','2026-01-01','2026-01-01')`);
  const db=asD1(sqlite);const now='2026-12-01T09:00:00.000+09:00';
  expect(await markEndedMusuboRetentionAnchors(db,now)).toBe(1);
  expect(await markExpiredTrialRetentionAnchors(db,now)).toBe(0);
  expect(await markEndedMusuboRetentionAnchors(db,'2026-12-02T09:00:00.000+09:00')).toBe(0);
  expect((await getTenantRetention(db,'t'))?.retention_anchor_at).toBe(now);
  sqlite.close();
});
