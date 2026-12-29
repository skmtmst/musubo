import { expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

it('共通カードを使う会社が順に退会しても別会社のカードと代理店の取引を保つ', async () => {
  const s = createTestD1({ foreignKeys: true, now: () => new Date('2026-12-28T00:00:00Z') });
  const run = (sql: string, ...args: unknown[]) => s.raw.prepare(sql).run(...args);
  try {
    for (const t of ['first', 'second', 'live']) {
      run("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES(?,?,'active','2026-01-01')", t, t);
      run("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES(?,?,?,?,?,?)", t,t,t,t,'token','secret');
    }

    for (const t of ['first', 'second', 'live']) {
      run("INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,group_policy_json,write_token) VALUES(?,?,?,'{\"slotCount\":10}','{}','private-token')",t,t,`private-${t}`);
      run("INSERT INTO visit_stamp_group_stores(line_account_id,card_id,rules_json,transfer_mode,joined_at) VALUES(?,?,'{}','zero','2026-01-01')", t,t);
      run("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES(?,?,?,?,?,?)",`${t}-other`,t,t,`${t}-other`,'token','secret');
      run("INSERT INTO visit_stamp_group_stores(line_account_id,card_id,rules_json,transfer_mode,joined_at) VALUES(?,?,'{}','zero','2026-01-01')",`${t}-other`,t);
      run("INSERT INTO visit_stamp_transfers(id,reason,from_card_id,from_friend_id,to_card_id,line_account_id,amount,occasion,created_at) VALUES(?,'store_card',?,?,?, ?,1,'join','2026-01-01')", t,t, `friend-${t}`,t, t);
    }
    run("INSERT INTO agencies(id,name,contact_name,email,link_code,created_by,created_at,updated_at) VALUES('agency','agency','contact','agency@example.invalid','1234567890','operator','2026-01-01','2026-01-01')");
    for (const t of ['first', 'second', 'live']) run("INSERT INTO agency_reward_entries(id,agency_id,tenant_id,company_name,invoice_id,kind,month,paid_month,gross_yen,base_yen,rate_permille,reward_yen,created_at) VALUES(?,'agency',?,?,?,'payment','2026-01','2026-01',1100,1000,100,100,'2026-01-01')",t,t,`private-${t}`,`invoice-${t}`);
    run("INSERT INTO agency_payouts(id,agency_id,month,amount_yen,paid_on,created_by,created_at) VALUES('payout','agency','2026-01',100,'2026-02-01','operator','2026-02-01')");
    const agency = s.raw.prepare('SELECT * FROM agencies').get();
    const payout = s.raw.prepare('SELECT * FROM agency_payouts').get();
    const liveStores = s.raw.prepare("SELECT * FROM visit_stamp_group_stores WHERE card_id='live' ORDER BY line_account_id").all();
    const liveCard = s.raw.prepare("SELECT * FROM visit_stamp_cards WHERE id='live'").get();
    const live = s.raw.prepare("SELECT * FROM agency_reward_entries WHERE id='live'").get();
    for (const t of ['first', 'second']) {
      run("UPDATE tenants SET plan_status='canceled' WHERE id=?", t);
      expect(await processTenantDataPurge({ DB:s.db, TENANT_PERSONAL_DATA_PURGE_ENABLED:'true' }, { now:'2026-12-28T00:00:00Z' })).toMatchObject({ completed:1, failedTenants:0 });
      expect(s.raw.prepare('SELECT company_name,reward_yen FROM agency_reward_entries WHERE id=?').get(t)).toEqual({ company_name:'', reward_yen:100 });
      expect(s.raw.prepare('SELECT * FROM visit_stamp_group_stores WHERE card_id=?').all(t)).toEqual([]);
      expect(s.raw.prepare('SELECT name,settings_json,group_policy_json,write_token FROM visit_stamp_cards WHERE id=?').get(t)).toEqual({name:'',settings_json:'{}',group_policy_json:null,write_token:''});
      expect(s.raw.prepare("SELECT * FROM visit_stamp_cards WHERE id='live'").get()).toEqual(liveCard);
      expect(s.raw.prepare('SELECT * FROM visit_stamp_transfers WHERE line_account_id=?').get(t)).toBeUndefined();
      expect(s.raw.prepare("SELECT * FROM visit_stamp_group_stores WHERE line_account_id='live'").get()).toBeDefined();
      expect(s.raw.prepare("SELECT * FROM visit_stamp_transfers WHERE line_account_id='live'").get()).toBeDefined();
      expect(s.raw.prepare("SELECT * FROM agency_reward_entries WHERE id='live'").get()).toEqual(live);
      expect(s.raw.prepare('SELECT * FROM agencies').get()).toEqual(agency);
      expect(s.raw.prepare('SELECT * FROM agency_payouts').get()).toEqual(payout);
      expect(s.raw.prepare("SELECT * FROM visit_stamp_group_stores WHERE card_id='live' ORDER BY line_account_id").all()).toEqual(liveStores);
      expect(s.raw.pragma('foreign_key_check')).toEqual([]);
    }
  } finally { s.raw.close(); }
});
