import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';

it('802 collects exactly the inventory cases and retains the audit after deletion', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    db.exec(`CREATE TABLE nen_photo_submissions(id TEXT PRIMARY KEY,line_account_id TEXT);
      CREATE TABLE media_file_scans(id TEXT PRIMARY KEY,subject_kind TEXT,subject_id TEXT,line_account_id TEXT,status TEXT);
      INSERT INTO nen_photo_submissions VALUES ('missing','a'),('clean','a'),('pending','a'),('mixed','a'),('blocked','a');
      INSERT INTO media_file_scans VALUES ('1','photo','clean','a','clean'),('2','photo','pending','a','pending'),('3','photo','mixed','a','clean'),('4','photo','mixed','a','pending'),('5','photo','blocked','a','quarantined');`);
    db.exec(readFileSync(new URL('../migrations/802_photo_safety_rechecks.sql', import.meta.url), 'utf8'));
    expect(db.prepare('SELECT photo_id FROM photo_safety_rechecks ORDER BY photo_id').all()).toEqual([{photo_id:'blocked'},{photo_id:'missing'},{photo_id:'mixed'},{photo_id:'pending'}]);
    db.exec("INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,revision,created_at) VALUES('e','missing','a','u','decision','rejected',1,'2026'); DELETE FROM nen_photo_submissions WHERE id='missing'");
    expect(db.prepare("SELECT photo_id,photo_id_history FROM photo_safety_recheck_events WHERE id='e'").get()).toEqual({photo_id:null,photo_id_history:'missing'});
  } finally { db.close(); }
});
