import { afterEach, expect, test, vi } from 'vitest';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
import { retryFailedOwnedImages } from './runtime-r2.js';

const fixtures: ReturnType<typeof createTestD1>[] = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.raw.close(); });

// 再試行の走査と所有照合に使う表だけで、件数の境目を軽く再現する。
function fixture(blocked = 0) {
  const f = createTestD1({attach:true}); fixtures.push(f);
  f.raw.exec(`
    CREATE TABLE hq_template_distribution_results(run_id TEXT,tenant_id TEXT,target_account_id TEXT,template_id TEXT,template_version_id TEXT,status TEXT);
    CREATE TABLE hq_template_owned_r2_keys(run_id TEXT,tenant_id TEXT,target_account_id TEXT,object_key TEXT,owner_token TEXT,state TEXT,updated_at TEXT);
    CREATE TABLE media(r2_key TEXT);
    CREATE TABLE media_versions(r2_key TEXT);
    CREATE TABLE rich_menu_pages(image_r2_key TEXT);
  `);
  for (let n = 0; n <= blocked; n++) {
    const id = String(n).padStart(3,'0');
    f.raw.prepare('INSERT INTO hq_template_distribution_results VALUES (?,\'tenant\',\'account\',\'template\',\'version\',\'failed\')').run(id);
    f.raw.prepare('INSERT INTO hq_template_owned_r2_keys VALUES (?,\'tenant\',\'account\',?,\'owner\',\'cleanup_pending\',\'2000-01-01T00:00:00.000Z\')').run(id,id);
    if (n < blocked) f.raw.prepare('INSERT INTO media VALUES (?)').run(id);
  }
  const bucket = {head:vi.fn(async () => ({customMetadata:{ownerToken:'owner'}})),delete:vi.fn(async () => {})};
  return {...f,bucket:bucket as unknown as R2Bucket,head:bucket.head,remove:bucket.delete};
}

test('片付け不能100組の後ろにも順番が回り、1回は20組までに収める', async () => {
  const f = fixture(100);
  await retryFailedOwnedImages(f.db,f.bucket);
  expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE updated_at<>'2000-01-01T00:00:00.000Z'").get()).toEqual({n:20});
  for (let n=0;n<5;n++) await retryFailedOwnedImages(f.db,f.bucket);
  expect(f.remove).toHaveBeenCalledWith('100');
  expect(f.raw.prepare("SELECT state FROM hq_template_owned_r2_keys WHERE object_key='100'").get()).toEqual({state:'cleaned'});
  expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='cleanup_pending'").get()).toEqual({n:100});
  expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE updated_at<>'2000-01-01T00:00:00.000Z'").get()).toEqual({n:101});
});

test('R2の障害を成功扱いにせず、次の組は処理する', async () => {
  const f = fixture(1);
  f.raw.exec('DELETE FROM media');
  f.head.mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(retryFailedOwnedImages(f.db,f.bucket)).rejects.toThrow('hq_template_image_cleanup_failed');
  expect(f.remove).toHaveBeenCalledWith('001');
  expect(f.remove).not.toHaveBeenCalledWith('000');
});

test('1組の台帳読み取りが失敗しても、次の組は処理する', async () => {
  const f = fixture(1);
  f.raw.exec('DELETE FROM media');
  const prepare = f.db.prepare.bind(f.db);
  vi.spyOn(f.db,'prepare').mockImplementation(sql => {
    if (sql.startsWith('SELECT object_key,owner_token,state')) {
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...args) => {
        if (args[0] === '000') throw new Error('read failed');
        return bind(...args);
      };
      return statement;
    }
    return prepare(sql);
  });
  await expect(retryFailedOwnedImages(f.db,f.bucket)).rejects.toThrow('hq_template_image_cleanup_failed');
  expect(f.remove).toHaveBeenCalledWith('001');
});
