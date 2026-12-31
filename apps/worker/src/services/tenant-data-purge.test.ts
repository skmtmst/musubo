import { listTestR2Objects } from '../test-utils/r2-list.js';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { cleanupLease } from './hq-media-cleanup-lease.js';
import { enqueueHqMediaCleanup, runHqMediaCleanupJob } from './hq-media-cleanup.js';
import { processTenantDataPurge } from './tenant-data-purge.js';
import { logger } from '@line-crm/shared/server';

/*
 * 退会後の顧客データ削除（★36-2）。
 *
 * 「消える」だけでなく「消えてはいけないものが残る」ことまで確かめる。
 * 条件は SQL そのものが仕様なので、手書きのモックではなく本物のSQLiteに当てる。
 */

const DAY = 24 * 60 * 60 * 1000;

function jst(offsetDays: number): string {
  // 2026-06-01 09:00 JST を基準にした相対時刻。実時刻に依らず結果が決まる。
  const base = Date.parse('2026-06-01T00:00:00.000Z');
  return new Date(base + offsetDays * DAY).toISOString();
}

/** 今回の実行時刻。保存期限(90日)の判定はここを基準にする。 */
const NOW = jst(0);

function createR2() {
  return {list: async (options: R2ListOptions) => listTestR2Objects([], options),  delete: vi.fn(async () => {}) } as unknown as R2Bucket & { delete: ReturnType<typeof vi.fn> };
}

describe('tenant data retention purge', () => {
  let sqlite: SqliteD1;

  beforeEach(() => {
    sqlite = createTestD1();
  });

  function seedTenant(
    id: string,
    retention: { anchor?: string | null; requested?: string | null; planStatus?: string; trialEndsAt?: string | null },
  ): void {
    sqlite.raw
      .prepare(
        `INSERT INTO tenants (id, name, plan_status, trial_ends_at, retention_anchor_at, purge_requested_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        `統括 ${id}`,
        retention.planStatus ?? 'canceled',
        retention.trialEndsAt ?? null,
        retention.anchor ?? null,
        retention.requested ?? null,
      );
    sqlite.raw
      .prepare(
        `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
         VALUES (?, ?, ?, 'token', 'secret', ?)`,
      )
      .run(`acc-${id}`, `channel-${id}`, `アカウント ${id}`, id);
  }

  function seedFriends(tenantId: string, count: number, prefix = 'u'): void {
    const insert = sqlite.raw.prepare(
      'INSERT INTO friends (id, line_user_id, line_account_id) VALUES (?, ?, ?)',
    );
    const many = sqlite.raw.transaction((total: number) => {
      for (let index = 0; index < total; index += 1) {
        insert.run(`${prefix}-${tenantId}-${index}`, `line-${prefix}-${tenantId}-${index}`, `acc-${tenantId}`);
      }
    });
    many(count);
  }

  function seedMedia(tenantId: string, r2Key: string): void {
    sqlite.raw
      .prepare(
        `INSERT INTO media (id, kind, filename, mime_type, size_bytes, r2_key, line_account_id)
         VALUES (?, 'image', 'a.png', 'image/png', 10, ?, ?)`,
      )
      .run(`media-${tenantId}`, r2Key, `acc-${tenantId}`);
  }

  /** 監査・支払の記録。削除対象に入れてはいけない。 */
  function seedInvoice(tenantId: string): void {
    sqlite.raw
      .prepare(
        `INSERT INTO billing_invoices (id, tenant_id, synced_at, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(`inv-${tenantId}`, tenantId, NOW, NOW);
  }

  function count(table: string, where: string, ...args: unknown[]): number {
    const row = sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args as never[]);
    return (row as { n: number }).n;
  }

  function seedHq(id: string) {
    const key = `private/hq-media/${id}/original.png`;
    sqlite.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES(?,'image','a','image/png',10,?)").run(`hq-${id}`,key);
    sqlite.raw.prepare("INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES(?,?,?,'upload')").run(`h-${id}`,id,`hq-${id}`);
    sqlite.raw.prepare("INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes) VALUES(?,?,1,?,'image/png',10)").run(`v-${id}`,`hq-${id}`,`private/hq-media/${id}/old.png`);
    sqlite.raw.prepare("INSERT INTO hq_media_publications(id,tenant_id,media_id,r2_key,source_key,size_bytes) VALUES(?,?,?,?,?,10)").run(`p-${id}`,id,`hq-${id}`,`hq-media-published/${id}.png`,key);
    for (const key of [`private/hq-media/${id}/abandoned.png`,`hq-media-published/${id}-abandoned.png`]) {
      sqlite.raw.prepare("INSERT INTO hq_media_storage_reservations(id,tenant_id,r2_key,size_bytes,expires_at,last_error) VALUES(?,?,?,10,'2000','PURGE_DEFERRED')").run(key,id,key);
    }
  }

  test.each([null,'old.png','original.png','ended.png','abandoned.png','ended-abandoned.png'])('統括原本・旧版・公開コピー・予約を回収し、契約中と他組織を守る（R2失敗=%s）', async (fail) => {
    sqlite.raw.pragma('foreign_keys = ON');
    seedTenant('ended',{anchor:jst(-91)});
    seedTenant('active',{planStatus:'active',requested:jst(-1)});
    seedTenant('retained',{anchor:jst(-1)});
    for (const id of ['ended','active','retained']) seedHq(id);
    seedMedia('active','media/active/independent.png');
    sqlite.raw.exec("INSERT INTO hq_media_deliveries(hq_media_id,line_account_id,media_id) VALUES('h-ended','acc-active','media-active')");
    const objects = new Set<string>(['media/active/independent.png']);
    for (const id of ['ended','active','retained']) for(const key of [
      `private/hq-media/${id}/original.png`,`private/hq-media/${id}/old.png`,
      `hq-media-published/${id}.png`,`private/hq-media/${id}/abandoned.png`,`hq-media-published/${id}-abandoned.png`,
    ]) objects.add(key);
    let pendingFailure=Boolean(fail);
    const bucket={list: async (options: R2ListOptions) => listTestR2Objects(objects, options), delete:vi.fn(async(keys:string|string[])=>{
      const list=Array.isArray(keys)?keys:[keys];
      if(pendingFailure && list.some(key=>key.endsWith(fail!))){pendingFailure=false;throw new Error('R2 unavailable');}
      for(const key of list) objects.delete(key);
    })} as unknown as R2Bucket;
    const first=await processTenantDataPurge({DB:sqlite.db,IMAGES:bucket},{now:NOW});
    if(fail) {
      expect(first.completed).toBe(0);
      expect(count('tenants',"id='ended' AND data_purged_at IS NULL")).toBe(1);
    }
    await processTenantDataPurge({DB:sqlite.db,IMAGES:bucket},{now:NOW});
    expect(count('media',"id='hq-ended'")).toBe(0);
    expect(count('media_versions',"media_id='hq-ended'")).toBe(0);
    expect([...objects].filter(k=>k.includes('/ended/') || k.startsWith('hq-media-published/ended'))).toEqual([]);
    expect(objects.size).toBe(11);
    expect(count('media',"id='media-active'")).toBe(1);
    expect(count('hq_media_readonly_copies',"media_id='media-active'")).toBe(1);
    for(const id of ['active','retained']) expect(count('media','id=?',`hq-${id}`)).toBe(1);
    const calls=vi.mocked(bucket.delete).mock.calls.length;
    await processTenantDataPurge({DB:sqlite.db,IMAGES:bucket},{now:NOW});
    expect(vi.mocked(bucket.delete).mock.calls.length).toBe(calls);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('写真を参照するメニューがあっても参照元から順に全消去する',async()=>{
    sqlite.raw.pragma('foreign_keys = ON');
    seedTenant('ended',{anchor:jst(-91)});seedHq('ended');
    sqlite.raw.exec(`INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES('org','acc-ended','test','ended');
      INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','test','s','acc-ended');
      INSERT INTO rt_menu_items(id,store_id,kind,name,price,image_media_id) VALUES('menu','store','a_la_carte','test',0,'hq-ended')`);
    expect((await processTenantDataPurge({DB:sqlite.db,IMAGES:createR2()},{now:NOW})).completed).toBe(1);
    expect(count('rt_menu_items','1=1')).toBe(0);
    expect(count('media',"id='hq-ended'")).toBe(0);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('R2削除後にDBが失敗しても所有台帳を保持して再試行できる',async()=>{
    sqlite.raw.pragma('foreign_keys = ON');
    seedTenant('ended',{anchor:jst(-91)});seedHq('ended');
    sqlite.raw.exec("CREATE TRIGGER fixture_media_delete BEFORE DELETE ON media BEGIN SELECT RAISE(ABORT,'fixture'); END");
    const bucket=createR2();
    const first=await processTenantDataPurge({DB:sqlite.db,IMAGES:bucket},{now:NOW});
    expect(first.failedTenants).toBe(1);
    expect(first.completed).toBe(0);
    expect(count('hq_media',"tenant_id='ended'")).toBe(1);
    expect(count('media',"id='hq-ended'")).toBe(1);
    sqlite.raw.exec('DROP TRIGGER fixture_media_delete');
    expect((await processTenantDataPurge({DB:sqlite.db,IMAGES:bucket},{now:NOW})).completed).toBe(1);
    expect(count('media',"id='hq-ended'")).toBe(0);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('816の実行中は待ち、期限後は引き継ぐ。終了組織への新規ジョブは拒否する', async () => {
    sqlite.raw.pragma('foreign_keys = ON');
    seedTenant('ended',{anchor:jst(-91)});seedHq('ended');
    const bucket=createR2();
    await enqueueHqMediaCleanup(sqlite.db,{tenantId:'ended',mediaId:'hq-ended',kind:'media',subjectId:'h-ended',keys:[]});
    expect(count('hq_media_cleanup_jobs','1=1')).toBe(0);
    sqlite.raw.prepare(`INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json,state,lease_token,lease_expires_at,destructive_started)
      VALUES('j','ended','hq-ended','media','h-ended','[]','deleting','owner',?,1)`).run(new Date(Date.now()+600_000).toISOString());
    expect((await processTenantDataPurge({DB:sqlite.db,IMAGES:bucket},{now:NOW})).completed).toBe(0);
    expect(bucket.delete).not.toHaveBeenCalled();
    expect(count('hq_media','1=1')).toBe(1);
    sqlite.raw.exec("UPDATE hq_media_cleanup_jobs SET lease_expires_at='2000'");
    expect(await runHqMediaCleanupJob(sqlite.db,bucket,'j')).toBe('held');
    const oldLease=cleanupLease(sqlite.db,'j','owner',new Date());
    vi.mocked(bucket.delete).mockImplementationOnce(async()=>{
      await expect(oldLease.refresh(true)).rejects.toMatchObject({code:'CLEANUP_LEASE_LOST'});
    });
    try {
      expect((await processTenantDataPurge({DB:sqlite.db,IMAGES:bucket},{now:NOW})).completed).toBe(1);
    } finally { await oldLease.stop(); }
    expect(count('media',"id='hq-ended'")).toBe(0);
    expect(count('hq_media_cleanup_jobs','1=1')).toBe(0);
  });

  test('複数アカウント配信を消し、別の統括の配信は残す', async () => {
    sqlite.raw.pragma('foreign_keys = ON');
    expect(sqlite.raw.pragma('foreign_keys', { simple: true })).toBe(1);
    seedTenant('t1', { anchor: jst(-91) });
    seedTenant('t2', { planStatus: 'active' });
    sqlite.raw.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('acc-t1-extra','extra','extra','token','secret','t1')").run();
    for (const id of ['t1', 't2']) {
      const accounts = id === 't1' ? ['acc-t1', 'acc-t1-extra'] : ['acc-t2'];
      sqlite.raw.prepare("INSERT INTO broadcasts(id,title,message_type,message_content,target_type,account_ids) VALUES(?, 'test', 'text', 'test', 'multi-account-dedup', ?)").run(`broadcast-${id}`, JSON.stringify(accounts));
      sqlite.raw.prepare("INSERT INTO broadcast_variants(id,broadcast_id,variant_key,messages_json,created_at) VALUES(?,?,'A','[]',?)").run(`variant-${id}`, `broadcast-${id}`, NOW);
      sqlite.raw.prepare("INSERT INTO broadcast_approval_events(id,broadcast_id,actor_staff_id,action,reason,created_at) VALUES(?,?,'reviewer','approved','approved',?)").run(`approval-${id}`, `broadcast-${id}`, NOW);
    }
    sqlite.raw.prepare("INSERT INTO broadcasts(id,title,message_type,message_content,target_type,account_ids) VALUES('mixed', 'test', 'text', 'test', 'multi-account-dedup', ?)").run(JSON.stringify(['acc-t1', 'acc-t2']));
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(result.failedTenants).toBe(0);
    expect(result.completed).toBe(1);
    expect(count('broadcasts', 'id = ?', 'broadcast-t1')).toBe(0);
    expect(count('broadcasts', 'id = ?', 'broadcast-t2')).toBe(1);
    expect(count('broadcasts', 'id = ?', 'mixed')).toBe(1);
    expect(count('broadcast_variants', 'id = ?', 'variant-t1')).toBe(0);
    expect(count('broadcast_variants', 'id = ?', 'variant-t2')).toBe(1);
    expect(sqlite.raw.prepare('SELECT broadcast_id, action, reason FROM broadcast_approval_events WHERE id = ?').get('approval-t1')).toEqual({ broadcast_id: null, action: 'approved', reason: 'approved' });
    expect(sqlite.raw.prepare('SELECT broadcast_id FROM broadcast_approval_events WHERE id = ?').get('approval-t2')).toEqual({ broadcast_id: 'broadcast-t2' });
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('外部キー有効時にひな形と現在の版を消し、別の統括は残す', async () => {
    sqlite.raw.pragma('foreign_keys = ON');
    for (const id of ['t1', 't2']) {
      seedTenant(id, id === 't1' ? { anchor: jst(-91) } : { planStatus: 'active' });
      sqlite.raw.prepare("INSERT INTO hq_templates (id, tenant_id, template_type, name) VALUES (?, ?, 'tag', 'test')").run(`h-${id}`, id);
      sqlite.raw.prepare("INSERT INTO hq_template_versions (id, tenant_id, template_id, version, definition_json, content_hash) VALUES (?, ?, ?, 1, '{}', 'hash')").run(`v-${id}`, id, `h-${id}`);
      sqlite.raw.prepare('UPDATE hq_templates SET current_version_id = ? WHERE id = ?').run(`v-${id}`, `h-${id}`);
    }
    sqlite.raw.prepare("INSERT INTO hq_template_distribution_runs(id,tenant_id,template_id,template_version_id,idempotency_fingerprint,status) VALUES('run','t1','h-t1','v-t1','fp','completed')").run();
    sqlite.raw.exec(`INSERT INTO hq_template_preflights(id,tenant_id,template_id,template_version_id,target_account_id,distribution_mode,idempotency_fingerprint,snapshot_token,status,expires_at) VALUES('pre','t1','h-t1','v-t1','acc-t1','create','fp','snap','ready','2099');
      INSERT INTO hq_template_distribution_results(run_id,tenant_id,template_id,template_version_id,target_account_id,preflight_id,idempotency_fingerprint,snapshot_token,status) VALUES('run','t1','h-t1','v-t1','acc-t1','pre','fp','snap','succeeded');
      INSERT INTO hq_template_owned_r2_keys(run_id,tenant_id,target_account_id,object_key,owner_token,state) VALUES('run','t1','acc-t1','key','owner','committed')`);
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(result.failedTenants).toBe(0);
    expect(result.completed).toBe(1);
    expect(count('hq_template_owned_r2_keys', 'tenant_id = ?', 't1')).toBe(0);
    expect(count('hq_template_distribution_results', 'tenant_id = ?', 't1')).toBe(0);
    expect(count('hq_template_preflights', 'tenant_id = ?', 't1')).toBe(0);
    expect(count('hq_template_distribution_runs', 'tenant_id = ?', 't1')).toBe(0);
    expect(count('hq_templates', 'tenant_id = ?', 't1')).toBe(0);
    expect(count('hq_template_versions', 'tenant_id = ?', 't1')).toBe(0);
    expect(count('hq_templates', "tenant_id = ? AND current_version_id = 'v-t2'", 't2')).toBe(1);
    expect(count('hq_template_versions', 'tenant_id = ?', 't2')).toBe(1);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test.each([
    ['action_score', `INSERT INTO action_score_rule_sets(id,line_account_id) VALUES('p','acc-t1'); INSERT INTO action_score_rule_versions(id,rule_set_id,version_number) VALUES('v','p',1); UPDATE action_score_rule_sets SET current_draft_version_id='v' WHERE id='p'; INSERT INTO friends(id,line_user_id,line_account_id) VALUES('f','u','acc-t1'); INSERT INTO friend_scores(id,friend_id,line_account_id,score_change,rule_version_id) VALUES('h','f','acc-t1',1,'v')`],
    ['automation', `INSERT INTO automation_definitions(id,line_account_id,name) VALUES('p','acc-t1','x'); INSERT INTO automation_versions(id,automation_id,version_number,trigger_type) VALUES('v','p',1,'x'); UPDATE automation_definitions SET current_draft_version_id='v' WHERE id='p'; INSERT INTO automation_runs(id,line_account_id,automation_id,automation_version_id,source_event_id,idempotency_key) VALUES('h','acc-t1','p','v','e','k')`],
    ['common_action', `INSERT INTO common_actions(id,line_account_id,name) VALUES('p','acc-t1','x'); INSERT INTO common_action_versions(id,common_action_id,version_number) VALUES('v','p',1); UPDATE common_actions SET current_draft_version_id='v' WHERE id='p'; INSERT INTO common_action_bindings(id,line_account_id,common_action_id,common_action_version_id,consumer_type,consumer_id) VALUES('h','acc-t1','p','v','x','c')`],
    ['mileage', `INSERT INTO mileage_programs(id,code,name,created_at,updated_at) VALUES('p0','p0','x','x','x'); INSERT INTO mileage_rewards(id,line_account_id,program_id,name,reward_kind) VALUES('p','acc-t1','p0','x','tag'); INSERT INTO mileage_reward_versions(id,reward_id,version_number,required_miles) VALUES('v','p',1,1); UPDATE mileage_rewards SET current_draft_version_id='v' WHERE id='p'; INSERT INTO mileage_redemptions(id,line_account_id,program_id,beneficiary_key,reward_id,reward_version_id,idempotency_key,request_fingerprint) VALUES('h','acc-t1','p0','f','p','v','key','hash')`],
    ['banner', `INSERT INTO banner_projects(id,tenant_id,name) VALUES('p','t1','x'); INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key,line_account_id) VALUES('m','image','x','x',1,'key',NULL); INSERT INTO banner_generations(id,tenant_id,project_id,mode,preset_key,aspect_ratio,api_size,quality,final_prompt) VALUES('g','t1','p','banner','x','x','x','low','x'); INSERT INTO banner_images(id,tenant_id,project_id,generation_id,media_id) VALUES('i','t1','p','g','m'); UPDATE banner_generations SET reference_image_id='i' WHERE id='g'`],
    ['staff', `INSERT INTO staff_members(id,name,role,api_key,tenant_id,assigned_line_account_id) VALUES('s','x','staff','key','t1','acc-t1'); UPDATE line_accounts SET created_by_staff_id='s' WHERE id='acc-t1'`],
    ['webinar', `INSERT INTO webinars(id,account_id,title,slug,created_at,updated_at) VALUES('w','acc-t1','x','x','x','x'); INSERT INTO webinar_video_assets(id,webinar_id,created_at,updated_at) VALUES('v','w','x','x'); UPDATE webinars SET video_asset_id='v' WHERE id='w'`],
  ])('外部キー有効の相互参照 %s を消去できる', async (_name, fixture) => {
    sqlite.raw.pragma('foreign_keys = ON');
    seedTenant('t1', { anchor: jst(-91) });
    sqlite.raw.exec(fixture);
    if (_name === 'banner') {
      // 統括原本は店に所属しない。815の所有権検査と813の台帳登録を通った実データを消す。
      expect(sqlite.raw.prepare("SELECT media_id FROM hq_media WHERE tenant_id='t1'").get()).toEqual({media_id:'m'});
    }
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(result.failedTenants).toBe(0);
    expect(result.completed).toBe(1);
    if (_name === 'banner') {
      for (const table of ['banner_images','banner_generations','banner_projects','hq_media']) expect(count(table, '1=1')).toBe(0);
    }
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('統括の削除で配送注文とその明細をともに消す', async () => {
    seedTenant('delivery', { anchor: jst(-91) });
    sqlite.raw.prepare("INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES ('org-delivery','acc-delivery','店','delivery')").run();
    sqlite.raw.prepare("INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES ('store-delivery','org-delivery','店','store','acc-delivery')").run();
    sqlite.raw.prepare("INSERT INTO rt_delivery_orders(id,account_id,store_id,service,external_order_id,order_number,received_at,created_at,updated_at) VALUES ('order-delivery','acc-delivery','store-delivery','line','external-delivery','1',1,1,1)").run();
    sqlite.raw.prepare("INSERT INTO rt_delivery_order_items(id,order_id,name,note,created_at) VALUES ('item-delivery','order-delivery','品名','注記',1)").run();
    expect((await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW })).completed).toBe(1);
    expect(count('rt_delivery_orders', 'id = ?', 'order-delivery')).toBe(0);
    expect(count('rt_delivery_order_items', 'id = ?', 'item-delivery')).toBe(0);
  });

  test('契約終了の統括は保護されたテンプレートも消し、許可を残さない', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    sqlite.raw.prepare("INSERT INTO hq_templates (id, tenant_id, template_type, name) VALUES ('h1', 't1', 'tag', 'test')").run();
    expect(() => sqlite.raw.prepare("DELETE FROM hq_templates WHERE id = 'h1'").run()).toThrow('HQ_TEMPLATE_USE_LOGICAL_ARCHIVE');
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(result.completed).toBe(1);
    expect(count('hq_templates', 'id = ?', 'h1')).toBe(0);
    expect(count('tenant_purge_guard', '1 = 1')).toBe(0);
  });

  test('期限切れの試用は保護表を消せるが、契約中は削除要請があっても保護表を消せない', async () => {
    seedTenant('trial', { planStatus: 'trialing', trialEndsAt: jst(-100), anchor: jst(-99) });
    seedTenant('active', { planStatus: 'active', requested: jst(-1) });
    seedTenant('future-trial', { planStatus: 'trialing', trialEndsAt: jst(1), requested: jst(-1) });
    sqlite.raw.prepare("INSERT INTO hq_templates (id, tenant_id, template_type, name) VALUES ('trial-h', 'trial', 'tag', 'test'), ('active-h', 'active', 'tag', 'test'), ('future-h', 'future-trial', 'tag', 'test')").run();
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(result.completed).toBe(1);
    expect(result.failedTenants).toBe(0);
    expect(result.tenants).toBe(1);
    expect(count('hq_templates', 'id = ?', 'trial-h')).toBe(0);
    expect(count('hq_templates', 'id = ?', 'active-h')).toBe(1);
    expect(count('hq_templates', 'id = ?', 'future-h')).toBe(1);
    expect(count('tenant_purge_guard', '1 = 1')).toBe(0);
  });

  test('保護表の削除が別の理由で失敗しても許可は残らない', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    sqlite.raw.prepare("INSERT INTO hq_templates (id, tenant_id, template_type, name) VALUES ('h1', 't1', 'tag', 'test')").run();
    sqlite.raw.exec("CREATE TRIGGER test_purge_guard_failure BEFORE DELETE ON hq_templates BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(result.failedTenants).toBe(1);
    expect(count('tenant_purge_guard', '1 = 1')).toBe(0);
    expect(count('hq_templates', 'id = ?', 'h1')).toBe(1);
  });

  test('失敗が続く3統括より未処理の統括を優先し、次の回に削除する', async () => {
    for (const id of ['a', 'b', 'c', 'd']) {
      seedTenant(id, { anchor: jst(-100) });
      sqlite.raw.prepare("INSERT INTO hq_templates (id, tenant_id, template_type, name) VALUES (?, ?, 'tag', 'test')").run(`h-${id}`, id);
    }
    sqlite.raw.exec("CREATE TRIGGER test_failure BEFORE DELETE ON hq_templates WHEN OLD.tenant_id <> 'd' BEGIN SELECT RAISE(ABORT, 'fixture'); END");
    const first = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(first.failedTenants).toBe(3);
    const next = new Date(Date.parse(NOW) + 6 * 60 * 60 * 1000).toISOString();
    const second = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: next });
    expect(second.completed).toBe(1);
    expect(count('hq_templates', 'tenant_id = ?', 'd')).toBe(0);
    expect(count('hq_templates', "tenant_id IN ('a','b','c')")).toBe(3);
  });

  test('予期しない失敗でも統括と削除済み件数を安全なコードで記録する', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    seedFriends('t1', 1);
    seedMedia('t1', 'private-object-key');
    sqlite.raw.exec("INSERT INTO media_usages(media_id,ref_kind,ref_id) VALUES('media-t1','template','fixture')");
    const DB = new Proxy(sqlite.db, { get(target, prop) {
      if (prop === 'prepare') return (sql: string) => {
        if (/^SELECT media\./.test(sql)) throw new Error('private-object-key secret-error');
        return target.prepare(sql);
      };
      return Reflect.get(target, prop);
    }});
    const result = await processTenantDataPurge({ DB, IMAGES: createR2() }, { now: NOW });
    expect(result.failedTenants).toBe(1);
    const audit = sqlite.raw.prepare("SELECT tenant_id, after_json FROM audit_events WHERE action='tenant_data.purge_failed'").get() as { tenant_id: string; after_json: string };
    expect(audit.tenant_id).toBe('t1');
    expect(JSON.parse(audit.after_json)).toMatchObject({ failureCode: 'unexpected_failure', deletedRows: 1 });
    expect(audit.after_json).not.toContain('private-object-key');
    expect(audit.after_json).not.toContain('secret-error');
    expect(result.deletedRows).toBe(1);
  });

  test.each(['status', 'deadline', 'musubo', 'permission', 'resumption'] as const)('削除中に対象の%sが変われば保護表の許可を発行しない', async (changed) => {
    seedTenant('t1', { anchor: jst(-91) });
    if (changed === 'permission') seedFriends('t1',1);
    if (changed === 'musubo' || changed === 'resumption') sqlite.raw.exec(`UPDATE tenants SET plan_status='exempt' WHERE id='t1';
      INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
      VALUES ('t1','{}','month','ended','2026-01-01','2026-01-01')`);
    let changedState = false;
    const DB = new Proxy(sqlite.db, { get(target, prop) {
      if (prop === 'batch') return async (statements: D1PreparedStatement[]) => {
        if (!changedState) {
          changedState = true;
          if (changed === 'status') sqlite.raw.prepare("UPDATE tenants SET plan_status='active' WHERE id='t1'").run();
          else if (changed === 'permission') sqlite.raw.exec(`UPDATE tenants SET plan_status='exempt' WHERE id='t1';
            INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
            VALUES('t1','{}','month','ended','2026-01-01','2026-01-01')`);
          else if (changed === 'resumption') sqlite.raw.exec("UPDATE musubo_tenant_billing SET resumption_requested_at='2026-05-01',resumption_consented_at='2026-05-01',resumption_offer_json='{}',resumption_line_account_id='acc-t1',resumption_friend_count=0,resumption_friend_measured_on='2026-05-01' WHERE tenant_id='t1'");
          else if (changed === 'musubo') sqlite.raw.exec("UPDATE musubo_tenant_billing SET status='active' WHERE tenant_id='t1'");
          else sqlite.raw.prepare("UPDATE tenants SET retention_anchor_at=? WHERE id='t1'").run(jst(-1));
        }
        return target.batch(statements);
      };
      return Reflect.get(target, prop);
    }});
    const result = await processTenantDataPurge({ DB, IMAGES: createR2(), TENANT_PERSONAL_DATA_PURGE_ENABLED: changed === 'musubo' || changed === 'resumption' ? 'true' : undefined }, { now: NOW });
    expect(changedState).toBe(true);
    if(changed === 'resumption') expect(sqlite.raw.prepare("SELECT status,resumption_requested_at FROM musubo_tenant_billing WHERE tenant_id='t1'").get()).toEqual({status:'ended',resumption_requested_at:'2026-05-01'});
    if (changed === 'permission') expect(count('friends',"line_account_id='acc-t1'")).toBe(1);
    expect(result.failedTenants).toBe(1);
    expect(result.completed).toBe(0);
    expect(count('tenant_purge_guard', '1 = 1')).toBe(0);
  });

  test('退会した統括のパスキーと所属だけを親より先に消し、期限切れの所属不明チャレンジも掃除する', async () => {
    seedTenant('retired', { anchor: jst(-91) });
    seedTenant('active', { planStatus: 'active' });
    const addStaff = sqlite.raw.prepare('INSERT INTO staff_members (id,name,api_key,role,tenant_id) VALUES (?,?,?,\'owner\',?)');
    addStaff.run('staff-retired', '退会', 'key-retired', 'retired');
    addStaff.run('staff-active', '利用中', 'key-active', 'active');
    const addKey = sqlite.raw.prepare("INSERT INTO staff_passkeys(credential_id,staff_id,public_key,device_type,created_at) VALUES (?,?, 'public', 'singleDevice', ?)");
    addKey.run('key-retired', 'staff-retired', NOW);
    addKey.run('key-active', 'staff-active', NOW);
    const addMembership = sqlite.raw.prepare('INSERT INTO line_account_hq_admin_memberships(line_account_id,staff_id) VALUES (?,?)');
    addMembership.run('acc-retired', 'staff-retired');
    addMembership.run('acc-retired', 'staff-active');
    addMembership.run('acc-active', 'staff-active');
    const addChallenge = sqlite.raw.prepare("INSERT INTO staff_passkey_challenges(token_hash,challenge,purpose,staff_id,expires_at,created_at) VALUES (?, 'challenge', 'login', ?, ?, ?)");
    addChallenge.run('retired', 'staff-retired', jst(2), NOW);
    addChallenge.run('active', 'staff-active', jst(2), NOW);
    addChallenge.run('orphan-expired', null, NOW, jst(-2));
    addChallenge.run('orphan-current', null, jst(1), NOW);

    expect((await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: '2026-06-01T09:00:00+09:00' })).completed).toBe(1);
    expect(sqlite.raw.prepare('SELECT credential_id FROM staff_passkeys').all()).toEqual([{ credential_id: 'key-active' }]);
    expect(sqlite.raw.prepare('SELECT line_account_id FROM line_account_hq_admin_memberships').all()).toEqual([{ line_account_id: 'acc-active' }]);
    expect(sqlite.raw.prepare('SELECT token_hash FROM staff_passkey_challenges ORDER BY token_hash').all()).toEqual([
      { token_hash: 'active' }, { token_hash: 'orphan-current' },
    ]);
    const audit = sqlite.raw.prepare('SELECT deleted_rows_by_table FROM tenant_data_purge_audit WHERE tenant_id=?').get('retired') as { deleted_rows_by_table: string };
    expect(JSON.parse(audit.deleted_rows_by_table)).toMatchObject({ staff_passkeys: 1, staff_passkey_challenges: 1, line_account_hq_admin_memberships: 2 });

    await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: jst(1) });
    expect(sqlite.raw.prepare('SELECT token_hash FROM staff_passkey_challenges').all()).toEqual([{ token_hash: 'active' }]);
  });

  test('期限切れの所属不明チャレンジが多い場合も上限を守って次回に掃除する', async () => {
    const add = sqlite.raw.prepare("INSERT INTO staff_passkey_challenges(token_hash,challenge,purpose,staff_id,expires_at,created_at) VALUES (?, 'challenge', 'login', NULL, ?, ?)");
    for (let i = 0; i < 201; i++) add.run(`orphan-${i}`, jst(-1), jst(-2));
    expect((await processTenantDataPurge({ DB: sqlite.db }, { now: NOW })).tenants).toBe(0);
    expect(count('staff_passkey_challenges', '1=1')).toBe(1);
    await processTenantDataPurge({ DB: sqlite.db }, { now: NOW });
    expect(count('staff_passkey_challenges', '1=1')).toBe(0);
  });

  test('チャレンジの掃除が失敗しても統括の削除を続け、固定の理由コードを記録する', async () => {
    seedTenant('retired', { anchor: jst(-91) });
    seedFriends('retired', 1);
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const db = { ...sqlite.db, prepare(sql: string) {
      if (sql.includes('WHERE expires_at <= ?')) throw new Error('private challenge detail');
      return sqlite.db.prepare(sql);
    } } as D1Database;
    try {
      const result = await processTenantDataPurge({ DB: db, IMAGES: createR2() }, { now: NOW });
      expect(result.completed).toBe(1);
      expect(count('friends', 'line_account_id = ?', 'acc-retired')).toBe(0);
      expect(logged).toHaveBeenCalledWith('tenant_data_purge.passkey_challenge_cleanup_failed');
      expect(JSON.stringify(logged.mock.calls)).not.toContain('private challenge detail');
    } finally { logged.mockRestore(); }
  });

  test('UTCの期限が現在時刻ちょうどなら掃除し、1ミリ秒後のものは残す', async () => {
    const add = sqlite.raw.prepare("INSERT INTO staff_passkey_challenges(token_hash,challenge,purpose,staff_id,expires_at,created_at) VALUES (?, 'challenge', 'login', NULL, ?, ?)");
    add.run('boundary', '2026-06-01T00:00:00.000Z', '2026-05-31T23:55:00.000Z');
    add.run('future', '2026-06-01T00:00:00.001Z', '2026-05-31T23:55:00.000Z');
    await processTenantDataPurge({ DB: sqlite.db }, { now: '2026-06-01T09:00:00+09:00' });
    expect(sqlite.raw.prepare('SELECT token_hash FROM staff_passkey_challenges').all()).toEqual([{ token_hash: 'future' }]);
  });

  test('保存期限(90日)が過ぎた統括の顧客データとR2画像を消し、支払の記録は残す', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    seedFriends('t1', 3);
    seedMedia('t1', 'images/t1.png');
    seedInvoice('t1');

    const IMAGES = createR2();
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES }, { now: NOW });

    expect(result.tenants).toBe(1);
    expect(result.completed).toBe(1);
    expect(count('friends', 'line_account_id = ?', 'acc-t1')).toBe(0);
    expect(count('media', 'line_account_id = ?', 'acc-t1')).toBe(0);
    // 支払の記録は retain。統括に紐づいていても消さない。
    expect(count('billing_invoices', 'tenant_id = ?', 't1')).toBe(1);
    // R2の実体も消す。
    expect(IMAGES.delete).toHaveBeenCalledWith(['images/t1.png']);
    expect(result.deletedObjects).toBe(1);
  });

  test('削除の実績が監査表に残り、統括に削除済みの印が付く', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    seedFriends('t1', 2);

    await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    const audit = sqlite.raw
      .prepare('SELECT * FROM tenant_data_purge_audit WHERE tenant_id = ?')
      .get('t1') as {
        reason: string;
        finished_at: string | null;
        deleted_rows: number;
        deleted_rows_by_table: string;
      };
    expect(audit.reason).toBe('expired');
    expect(audit.finished_at).not.toBeNull();
    expect(audit.deleted_rows).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(audit.deleted_rows_by_table).friends).toBe(2);

    const tenant = sqlite.raw.prepare('SELECT data_purged_at FROM tenants WHERE id = ?').get('t1') as {
      data_purged_at: string | null;
    };
    expect(tenant.data_purged_at).not.toBeNull();
  });

  test('保存期限内の統括は消さない', async () => {
    seedTenant('t1', { anchor: jst(-89) });
    seedFriends('t1', 2);

    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    expect(result.tenants).toBe(0);
    expect(count('friends', 'line_account_id = ?', 'acc-t1')).toBe(2);
  });

  test('早期削除の要請があれば90日を待たずに消し、理由をimmediateで残す', async () => {
    seedTenant('t1', { anchor: jst(-3), requested: jst(-1) });
    seedFriends('t1', 2);

    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    expect(result.completed).toBe(1);
    expect(count('friends', 'line_account_id = ?', 'acc-t1')).toBe(0);
    const audit = sqlite.raw
      .prepare('SELECT reason FROM tenant_data_purge_audit WHERE tenant_id = ?')
      .get('t1') as { reason: string };
    expect(audit.reason).toBe('immediate');
  });

  test('1回の行数に上限があり、途中で止まっても次の回が続きから消す', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    // 1回の上限(5000行)を超える量。1回目では消し切れない。
    seedFriends('t1', 5001);

    const first = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(first.deletedRows).toBe(5000);
    expect(first.completed).toBe(0);
    expect(count('friends', 'line_account_id = ?', 'acc-t1')).toBe(1);
    // 消し終えていないので印は付かず、次の回も同じ統括が対象になる。
    const midway = sqlite.raw.prepare('SELECT data_purged_at FROM tenants WHERE id = ?').get('t1') as {
      data_purged_at: string | null;
    };
    expect(midway.data_purged_at).toBeNull();
    const midAudit = sqlite.raw
      .prepare('SELECT finished_at FROM tenant_data_purge_audit WHERE tenant_id = ?')
      .get('t1') as { finished_at: string | null };
    expect(midAudit.finished_at).toBeNull();

    const second = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });
    expect(second.completed).toBe(1);
    expect(count('friends', 'line_account_id = ?', 'acc-t1')).toBe(0);
  }, 60_000);

  test('無料体験が終わったままの統括に、体験終了の時刻を起点として入れる', async () => {
    const trialEndsAt = jst(-10);
    seedTenant('t1', { planStatus: 'trialing', trialEndsAt, anchor: null });

    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    expect(result.anchoredTrials).toBe(1);
    const tenant = sqlite.raw.prepare('SELECT retention_anchor_at FROM tenants WHERE id = ?').get('t1') as {
      retention_anchor_at: string | null;
    };
    // 点検した時刻ではなく、実際に体験が終わった時刻を起点にする。
    expect(tenant.retention_anchor_at).toBe(trialEndsAt);
    // まだ90日経っていないので削除はしない。
    expect(result.tenants).toBe(0);
  });

  test('他の統括のデータは消さない', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    seedFriends('t1', 2);
    seedTenant('t2', { anchor: null, planStatus: 'active' });
    seedFriends('t2', 2);

    await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    expect(count('friends', 'line_account_id = ?', 'acc-t1')).toBe(0);
    expect(count('friends', 'line_account_id = ?', 'acc-t2')).toBe(2);
  });

  test('削除を拒まれた統括は記録して再試行し、別の統括は完了する', async () => {
    seedTenant('t1', { anchor: jst(-93) }); seedMedia('t1', 'private/t1.png');
    seedTenant('t2', { anchor: jst(-92) }); seedFriends('t2', 1);
    sqlite.raw.exec(`CREATE TRIGGER fixture_retention_delete_guard BEFORE DELETE ON media
      WHEN OLD.id = 'media-t1' BEGIN SELECT RAISE(ABORT, 'HQ_TEMPLATE_USE_LOGICAL_ARCHIVE'); END`);
    const IMAGES = createR2();
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES }, { now: NOW });
    expect(result.completed).toBe(1);
    expect(count('friends', 'line_account_id = ?', 'acc-t2')).toBe(0);
    expect(count('media', 'id = ?', 'media-t1')).toBe(1);
    expect(IMAGES.delete).toHaveBeenCalledWith(['private/t1.png']);
    expect(sqlite.raw.prepare('SELECT data_purged_at FROM tenants WHERE id=?').get('t1')).toEqual({ data_purged_at: null });
    const audit = sqlite.raw.prepare("SELECT after_json FROM audit_events WHERE tenant_id=? AND action='tenant_data.purge_failed'").get('t1') as { after_json: string };
    expect(JSON.parse(audit.after_json)).toMatchObject({ table: 'media', failureCode: 'logical_archive_only', r2DeletedBeforeFailure: 1 });
    expect(audit.after_json).not.toContain('private/t1.png');
    const retry = await processTenantDataPurge({ DB: sqlite.db, IMAGES }, { now: NOW });
    expect(retry.tenants).toBe(1);
    expect(retry.completed).toBe(0);
  });

  /*
   * タグ未設定のフォームも削除対象へ含めるため、利用アカウントから所属を解決する。
   * 別の統括でも共有しているフォームや所属不明のフォームは、他者のデータを消さないよう保持する。
   */
  function seedTag(id: string, accountId: string): void {
    sqlite.raw
      .prepare(`INSERT INTO tags (id, name, line_account_id) VALUES (?, ?, ?)`)
      .run(id, `タグ ${id}`, accountId);
  }

  function seedForm(id: string, tagId: string | null, accountIds: string[]): void {
    // 公開版は INSERT のトリガが作る（手で足すと版番号が重なる）。
    sqlite.raw
      .prepare(`INSERT INTO forms (id, name, on_submit_tag_id) VALUES (?, ?, ?)`)
      .run(id, `フォーム ${id}`, tagId);
    const link = sqlite.raw.prepare(`INSERT INTO form_accounts (form_id, line_account_id) VALUES (?, ?)`);
    for (const accountId of accountIds) link.run(id, accountId);
  }

  function formCount(where: string, ...args: unknown[]): number {
    return count('forms', where, ...args);
  }

  test('タグを付けていないフォームも消える（子の版も一緒に）', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    seedForm('f1', null, ['acc-t1']);

    await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    expect(formCount('id = ?', 'f1')).toBe(0);
    expect(count('form_versions', 'form_id = ?', 'f1')).toBe(0);
    expect(count('form_accounts', 'form_id = ?', 'f1')).toBe(0);
  });

  test('タグを付けているフォームも今までどおり消える', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    seedTag('tag-1', 'acc-t1');
    seedForm('f1', 'tag-1', ['acc-t1']);

    await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    expect(formCount('id = ?', 'f1')).toBe(0);
  });

  test('ほかの店のフォームは消えない', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    seedTenant('t2', { anchor: null, planStatus: 'active' });
    seedForm('f1', null, ['acc-t1']);
    seedForm('f2', null, ['acc-t2']);

    await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    expect(formCount('id = ?', 'f1')).toBe(0);
    expect(formCount('id = ?', 'f2')).toBe(1);
  });

  test('統括をまたいで使うフォームはどちらの削除でも消さない', async () => {
    seedTenant('t1', { anchor: jst(-91) });
    seedTenant('t2', { anchor: null, planStatus: 'active' });
    // 両方の統括の店で使う1つのフォーム。
    seedForm('shared', null, ['acc-t1', 'acc-t2']);

    await processTenantDataPurge({ DB: sqlite.db, IMAGES: createR2() }, { now: NOW });

    // 本体は残る。t1 側の利用だけ外れ、t2 側の利用は残る。
    expect(formCount('id = ?', 'shared')).toBe(1);
    expect(count('form_accounts', 'form_id = ? AND line_account_id = ?', 'shared', 'acc-t1')).toBe(0);
    expect(count('form_accounts', 'form_id = ? AND line_account_id = ?', 'shared', 'acc-t2')).toBe(1);
  });

  function seedDocument(tenantId: string) {
    seedFriends(tenantId, 1); seedForm(`f-${tenantId}`, null, [`acc-${tenantId}`]);
    sqlite.raw.prepare(`INSERT INTO form_submissions(id,form_id,friend_id,data) VALUES (?, ?, ?, '{}')`).run(`answer-${tenantId}`, `f-${tenantId}`, `u-${tenantId}-0`);
    sqlite.raw.prepare(`INSERT INTO form_submission_files(id,line_account_id,form_id,block_id,friend_id,submission_id,file_kind,side,r2_key,filename,mime_type,size_bytes,scan_id,created_at)
      VALUES (?, ?, ?, 'b', ?, ?, 'pdf', 'single', ?, 'a.pdf', 'application/pdf', 10, 'scan', ?)`)
      .run(`doc-${tenantId}`, `acc-${tenantId}`, `f-${tenantId}`, `u-${tenantId}-0`, `answer-${tenantId}`, `private/form-documents/${tenantId}.pdf`, NOW);
  }
  test.each(['expired', 'requested'])('書類は%sの削除で実体まで消し、別の統括は守る', async reason => {
    seedTenant('t1', reason === 'expired' ? { anchor: jst(-91) } : { requested: jst(-1) }); seedDocument('t1');
    seedTenant('t2', { planStatus: 'active' }); seedDocument('t2');
    const IMAGES = createR2();
    expect((await processTenantDataPurge({ DB: sqlite.db, IMAGES }, { now: NOW })).completed).toBe(1);
    expect(count('form_submission_files', 'id = ?', 'doc-t1')).toBe(0);
    expect(count('form_submission_files', 'id = ?', 'doc-t2')).toBe(1);
    expect(IMAGES.delete).toHaveBeenCalledWith(['private/form-documents/t1.pdf']);
  });
  test('書類をR2から消せない時は行と親を残し、次回に消し直す', async () => {
    seedTenant('t1', { requested: jst(-1) }); seedDocument('t1');
    const IMAGES = createR2(); IMAGES.delete.mockRejectedValueOnce(new Error('R2 offline'));
    const first = await processTenantDataPurge({ DB: sqlite.db, IMAGES }, { now: NOW });
    expect(first.completed).toBe(0); expect(first.failedObjects).toBe(1);
    expect(count('form_submission_files', 'id = ?', 'doc-t1')).toBe(1);
    expect(count('form_submissions', 'id = ?', 'answer-t1')).toBe(1);
    expect(count('friends', 'id = ?', 'u-t1-0')).toBe(1);
    expect((await processTenantDataPurge({ DB: sqlite.db, IMAGES }, { now: NOW })).completed).toBe(1);
    expect(count('form_submission_files', 'id = ?', 'doc-t1')).toBe(0);
    expect(IMAGES.delete).toHaveBeenCalledTimes(2);
  });
  test('通知専用の時間帯とoutboxも退会した統括だけを子から削除する',async()=>{
    seedTenant('window-ended',{anchor:jst(-100)});seedTenant('window-active',{planStatus:'active'});
    for(const id of ['window-ended','window-active']){
      sqlite.raw.prepare("INSERT INTO rt_organizations(id,account_id,name) VALUES(?,?,'試験')").run(id,'acc-'+id);
      sqlite.raw.prepare("INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES(?,?,'試験',?,?)").run(id,id,id,'acc-'+id);
      sqlite.raw.prepare("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status) VALUES(?,?,?,'店長','store_manager','active')").run(id,id,id);
      sqlite.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES(?,?,'key','2030-01-01T00:00:00Z','2030-01-01T00:05:00Z','test','close','full',0)").run(id,id);
      sqlite.raw.prepare("INSERT INTO rt_inventory_window_outbox(id,task_id,generation,membership_id,retry_key) VALUES(?,?,1,?,?)").run(id,id,id,id);
    }
    await processTenantDataPurge({DB:sqlite.db,IMAGES:createR2()},{now:NOW});
    expect(count('rt_inventory_window_tasks',"id='window-ended'")).toBe(0);expect(count('rt_inventory_window_outbox',"id='window-ended'")).toBe(0);
    expect(count('rt_inventory_window_tasks',"id='window-active'")).toBe(1);expect(count('rt_inventory_window_outbox',"id='window-active'")).toBe(1);
  });

  test('画像の選択前に終了経路へ変わっても許可なしでは画像と行を残す',async()=>{
    seedTenant('t1',{anchor:jst(-120)});
    sqlite.raw.exec("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key,line_account_id) VALUES('permission-image','image','fixture','image/png',1,'permission-key','acc-t1')");
    let changed=false;
    const DB=new Proxy(sqlite.db,{get(target,prop){
      if(prop==='prepare')return (sql:string)=>{
        if(!changed && sql.includes('SELECT media.rowid AS purge_rowid')){
          changed=true;
          sqlite.raw.exec(`UPDATE tenants SET plan_status='exempt' WHERE id='t1';
            INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
            VALUES('t1','{}','month','ended','2026-01-01','2026-01-01')`);
        }
        return target.prepare(sql);
      };
      return Reflect.get(target,prop);
    }});
    const images=createR2();
    await processTenantDataPurge({DB,IMAGES:images},{now:NOW});
    expect(changed).toBe(true);expect(images.delete).not.toHaveBeenCalled();
    expect(sqlite.raw.prepare("SELECT id FROM media WHERE id='permission-image'").get()).toBeDefined();
  });

});
