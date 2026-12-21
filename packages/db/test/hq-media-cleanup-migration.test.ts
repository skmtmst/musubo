import Database from 'better-sqlite3';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {purgeTablesChildFirst} from '../src/data-retention-tables.js';

it('削除済みの旧バナーを遡ってゴミ箱へ入れず、既存台帳を一切更新しない',()=>{
  const raw=new Database(':memory:');
  try{
    raw.exec(execFileSync('git',['show','2c1ac49ab9:packages/db/bootstrap.sql'],{encoding:'utf8'}));
    raw.pragma('foreign_keys=ON');
    raw.exec(`INSERT INTO tenants(id,name) VALUES('migration-hq','fixture');
      INSERT INTO banner_projects(id,tenant_id,name) VALUES('p','migration-hq','fixture');
      INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('legacy','image','fixture','image/png',1,'banner/legacy');
      INSERT INTO banner_images(id,tenant_id,project_id,media_id,source,deleted_at) VALUES('b','migration-hq','p','legacy','generated','2020-01-01');`);
    const tables=['media','media_versions','hq_media','hq_media_trash','hq_media_deliveries'];
    const snapshot=()=>tables.map(table=>raw.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    const before=snapshot();
    raw.exec(readFileSync(new URL('../migrations/816_hq_media_cleanup.sql',import.meta.url),'utf8'));
    expect(snapshot()).toEqual(before);
    expect(raw.prepare('SELECT * FROM hq_media_cleanup_jobs').all()).toEqual([]);
    expect(raw.prepare('SELECT * FROM hq_media_trash').all()).toEqual([]);
    expect(raw.pragma('foreign_key_check')).toEqual([]);
  }finally{raw.close();}
});
it('統括全体の保存期限でも削除ジョブの担当を先に外してからmediaを処理する',()=>{
  const order=purgeTablesChildFirst();
  expect(order.indexOf('hq_media_cleanup_checks')).toBeLessThan(order.indexOf('hq_media_cleanup_jobs'));
  expect(order.indexOf('hq_media_cleanup_jobs')).toBeLessThan(order.indexOf('media'));
});
it('原本と対象IDから処理中ジョブを探すときに索引を使う',()=>{
  const raw=new Database(':memory:');
  try{
    raw.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));
    for(const column of ['media_id','subject_id']){
      const plan=raw.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM hq_media_cleanup_jobs WHERE ${column}=? AND state='deleting'`).all('fixture') as Array<{detail:string}>;
      expect(plan.some(row=>/USING (?:COVERING )?INDEX/.test(row.detail) && row.detail.includes(column))).toBe(true);
    }
  }finally{raw.close();}
});
