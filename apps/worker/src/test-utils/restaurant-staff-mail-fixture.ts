import type {SqliteD1} from './d1-sqlite.js';
/** Existing queue fixtures use line_uid as a synthetic destination. Give those fixtures
 * a verified staff email too; customer LINE fixtures and assertions stay independent. */
export function seedRestaurantStaffMailFixture(fixture:SqliteD1, accountId?:string) {
 if(accountId)fixture.raw.prepare("INSERT OR IGNORE INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES(?,?,'試験','fixture','fixture')").run(accountId,'mail-fixture-'+accountId);
 fixture.raw.exec(`CREATE TRIGGER test_staff_mail_insert AFTER INSERT ON rt_memberships WHEN NEW.line_uid IS NOT NULL AND NEW.staff_id IS NULL BEGIN
 INSERT OR IGNORE INTO staff_members(id,name,email,email_verified_at,role,api_key,tenant_id)
 VALUES('mail-'||NEW.id,NEW.staff_name,NEW.line_uid||'@example.test','2027-01-01','staff','mail-'||NEW.id,
 (SELECT la.tenant_id FROM rt_organizations o JOIN line_accounts la ON la.id=o.account_id WHERE o.id=NEW.organization_id));
 UPDATE rt_memberships SET staff_id='mail-'||NEW.id WHERE id=NEW.id; END;
 CREATE TRIGGER test_staff_mail_update AFTER UPDATE OF line_uid ON rt_memberships WHEN NEW.staff_id IS NULL OR NEW.staff_id LIKE 'mail-%' BEGIN
 INSERT OR IGNORE INTO staff_members(id,name,email,email_verified_at,role,api_key) VALUES('mail-'||NEW.id,NEW.staff_name,NEW.line_uid||'@example.test','2027-01-01','staff','mail-'||NEW.id);
 UPDATE staff_members SET email=NEW.line_uid||'@example.test' WHERE id='mail-'||NEW.id;
 UPDATE rt_memberships SET staff_id='mail-'||NEW.id WHERE id=NEW.id; END;`);
}
