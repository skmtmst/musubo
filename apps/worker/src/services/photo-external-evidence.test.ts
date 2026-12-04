import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { photoExternalEvidenceSql } from '@line-crm/db/photo-safety-sql';
import { recordPhotoExternalEvidence } from './photo-external-evidence.js';

let raw: Database.Database;
let db: D1Database;
const evidence = { photoId: 'p', accountId: 'a', scanId: 's', scanRevision: 4, originalKey: 'original', reviewKey: 'review', publicKey: 'public', originalEtag: 'o1', reviewEtag: 'r1', publicEtag: 'p1', originalHash: 'hash', actorId: 'system' };

beforeEach(() => {
 raw = new Database(':memory:');
 raw.exec(`CREATE TABLE nen_photo_submissions(id TEXT, line_account_id TEXT, r2_key TEXT, review_r2_key TEXT, public_r2_key TEXT, content_hash TEXT);
 CREATE TABLE media_file_scans(id TEXT,subject_kind TEXT,subject_id TEXT,line_account_id TEXT,status TEXT,confirmation_revision INTEGER);
 CREATE TABLE photo_safety_recheck_events(id TEXT,photo_id TEXT,line_account_id TEXT,actor_id TEXT,action TEXT,outcome TEXT,reason TEXT,revision INTEGER,scan_id TEXT,scan_revision INTEGER,original_etag TEXT,original_sha256 TEXT,review_etag TEXT,public_etag TEXT,created_at TEXT);
 INSERT INTO nen_photo_submissions VALUES ('p','a','original','review','public','hash');
 INSERT INTO media_file_scans VALUES ('s','photo','p','a','clean',4);`);
 db = { prepare: (sql: string) => ({ bind: (...params: unknown[]) => ({ run: async () => ({ meta: { changes: raw.prepare(sql).run(...params as never[]).changes } }) }) }) } as unknown as D1Database;
});
afterEach(() => raw.close());
const allowed = () => !!raw.prepare(`SELECT id FROM nen_photo_submissions ps WHERE ${photoExternalEvidenceSql('ps')}`).get();

describe('external photo evidence', () => {
 it('records a scan of the same photo and scan revision', async () => {
  expect(await recordPhotoExternalEvidence(db, evidence)).toBe(true);
  expect(allowed()).toBe(true);
 });
 it.each(["UPDATE nen_photo_submissions SET content_hash='changed'", "UPDATE nen_photo_submissions SET public_r2_key='changed'", "UPDATE media_file_scans SET confirmation_revision=5", "UPDATE media_file_scans SET status='pending'", "UPDATE media_file_scans SET line_account_id='other'"])
 ('does not record evidence if the data changed during scanning: %s', async sql => {
  raw.exec(sql);
  expect(await recordPhotoExternalEvidence(db, evidence)).toBe(false);
  expect(allowed()).toBe(false);
 });
 it.each(["UPDATE nen_photo_submissions SET content_hash='changed'", "UPDATE nen_photo_submissions SET review_r2_key='changed'", "UPDATE media_file_scans SET confirmation_revision=5", "UPDATE media_file_scans SET status='quarantined'", "UPDATE photo_safety_recheck_events SET reason='not json'"])
 ('invalidates recorded evidence after a change: %s', async sql => {
  expect(await recordPhotoExternalEvidence(db, evidence)).toBe(true);
  raw.exec(sql);
  expect(allowed()).toBe(false);
 });
});
