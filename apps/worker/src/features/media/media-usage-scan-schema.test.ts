import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { scanMediaUsage, scanSingleMediaUsage } from './media-usage-scan.js';

function asD1(sqlite: Database.Database): D1Database {
  const d1 = {
    prepare(query: string) {
      const prepared = () => sqlite.prepare(query);
      return {
        bind(...params: unknown[]) {
          return {
            async run() {
              const result = prepared().run(...params);
              return { success: true, results: [], meta: { changes: result.changes } };
            },
            async first<T>() {
              return (prepared().get(...params) as T) ?? null;
            },
            async all<T>() {
              return { success: true, results: prepared().all(...params) as T[], meta: {} };
            },
          };
        },
      };
    },
    async batch(statements: D1PreparedStatement[]) {
      return Promise.all(statements.map((statement) => statement.run()));
    },
  };
  return d1 as unknown as D1Database;
}

describe('登録メディアの厳密走査と実DBスキーマ', () => {
  let sqlite: Database.Database;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    sqlite.exec(readFileSync(
      join(import.meta.dirname, '../..', '..', '..', '..', 'packages', 'db', 'bootstrap.sql'),
      'utf8',
    ));
    sqlite.prepare(
      `INSERT INTO line_accounts
         (id, channel_id, name, channel_secret, channel_access_token, created_at, updated_at)
       VALUES ('account-1', 'channel-1', 'Account 1', 'secret', 'token',
               '2026-08-31T10:00:00.000', '2026-08-31T10:00:00.000')`,
    ).run();
    sqlite.prepare(
      `INSERT INTO media
         (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key, created_at)
       VALUES ('media-1', 'account-1', 'image', '案内.png', 'image/png', 100,
               'media/guide.png', '2026-08-31T10:00:00.000')`,
    ).run();
    db = asD1(sqlite);
  });

  it('定期走査も送る前の固定画像だけを既存の配信使用先へ記録する', async () => {
    const snapshot = JSON.stringify({accounts:{'account-1':{values:{banner:'https://example.com/images/media/guide.png'}}}});
    for (const status of ['scheduled','sending','sent','draft']) {
      sqlite.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,line_account_id,status,common_var_snapshot)
        VALUES (?,?,'image','{}','account-1',?,?)`).run(status,status,status,snapshot);
    }
    await scanMediaUsage(db,'2026-09-01T00:00:00.000'); // テンプレート
    const scanned = await scanMediaUsage(db,'2026-09-01T00:01:00.000');
    expect(scanned).toMatchObject({source:'broadcast',matched:2});
    expect(sqlite.prepare(`SELECT ref_kind,ref_id FROM media_usages ORDER BY ref_id`).all()).toEqual([
      {ref_kind:'broadcast',ref_id:'scheduled'}, {ref_kind:'broadcast',ref_id:'sending'},
    ]);
  });

  it.each(['strict', 'periodic'])('%s走査は再開できる停止中の統括配信だけ固定画像を保護する', async mode => {
    sqlite.prepare("INSERT INTO tenants(id,name) VALUES ('hq','統括')").run();
    const cases = [
      ['resumable', 'sending', 'stopped', 0, true],
      ['cancelled', 'sending', 'cancelled', 0, true],
      ['sent', 'sent', 'stopped', 0, true],
      ['excluded', 'sending', 'stopped', 1, true],
      ['store-only', 'sending', 'stopped', 0, false],
      ['scheduled-stopped', 'scheduled', 'stopped', 0, true],
    ] as const;
    for (const [id, status, runStatus, excluded, hq] of cases) {
      sqlite.prepare(`INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json,status)
        VALUES (?,'hq',?,'owner','{}',?)`).run(id,id,runStatus);
      sqlite.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,line_account_id,status,stopped_at,hq_run_id,common_var_snapshot)
        VALUES (?,?,'image','{}','account-1',?,'2026-09-01',?,?)`)
        .run(id,id,status,hq ? id : null,JSON.stringify({accounts:{'account-1':{values:{banner:'https://example.com/images/media/guide.png'}}}}));
      if (hq) sqlite.prepare(`INSERT INTO hq_broadcast_targets(run_id,line_account_id,account_name,broadcast_id,excluded)
        VALUES (?,'account-1','店',?,?)`).run(id,id,excluded);
    }
    if (mode === 'strict') {
      await scanSingleMediaUsage(db,'2026-09-01T00:00:00.000',{id:'media-1',r2_key:'media/guide.png'});
    } else {
      await scanMediaUsage(db,'2026-09-01T00:00:00.000');
      await scanMediaUsage(db,'2026-09-01T00:01:00.000');
    }
    expect(sqlite.prepare('SELECT ref_id FROM media_usages ORDER BY ref_id').all()).toEqual([{ref_id:'resumable'}]);
  });

  it('現行列だけを読み、複数吹き出しと画像列の参照を落とさない', async () => {
    const mediaUrl = 'https://example.com/images/media/guide.png';
    sqlite.prepare(
      `INSERT INTO broadcasts
         (id, title, message_type, message_content, line_account_id, message_bubbles_json)
       VALUES ('broadcast-1', 'お知らせ', 'text', '本文', 'account-1', ?)`,
    ).run(JSON.stringify([{ type: 'image', originalContentUrl: mediaUrl }]));
    sqlite.prepare(
      `INSERT INTO scenarios (id, name, trigger_type, line_account_id)
       VALUES ('scenario-1', '来店後', 'manual', 'account-1')`,
    ).run();
    sqlite.prepare(
      `INSERT INTO scenario_steps
         (id, scenario_id, step_order, message_type, message_content, message_bubbles_json)
       VALUES ('step-1', 'scenario-1', 0, 'text', '本文', ?)`,
    ).run(JSON.stringify([{ type: 'image', originalContentUrl: mediaUrl }]));
    sqlite.prepare(
      `INSERT INTO nen_columns
         (id, slug, title, article_url, image_url, line_account_id, created_at, updated_at)
       VALUES ('column-1', 'care', '夏のケア', 'https://example.com/care', ?, 'account-1',
               '2026-08-31T10:00:00.000', '2026-08-31T10:00:00.000')`,
    ).run(mediaUrl);
    sqlite.prepare(
      `INSERT INTO webinars
         (id, account_id, title, slug, status, video_prefix, created_at, updated_at)
       VALUES ('webinar-1', 'account-1', '使い方講座', 'guide', 'draft', ?,
               '2026-08-31T10:00:00.000', '2026-08-31T10:00:00.000')`,
    ).run('media/guide.png');

    const result = await scanSingleMediaUsage(
      db,
      '2026-08-30T10:00:00.000+09:00',
      { id: 'media-1', r2_key: 'media/guide.png' },
    );

    expect(result).toMatchObject({ scanned: 1, matched: 4 });
    expect(sqlite.prepare(
      `SELECT ref_kind, ref_id FROM media_usages WHERE media_id = 'media-1'
       ORDER BY ref_kind, ref_id`,
    ).all()).toEqual([
      { ref_kind: 'broadcast', ref_id: 'broadcast-1' },
      { ref_kind: 'nen_column', ref_id: 'column-1' },
      { ref_kind: 'scenario_step', ref_id: 'step-1' },
      { ref_kind: 'webinar', ref_id: 'webinar-1' },
    ]);
  });

  it('削除直前は200件を超える使用先も全件数える', async () => {
    const insert = sqlite.prepare(
      `INSERT INTO broadcasts
         (id, title, message_type, message_content, line_account_id)
       VALUES (?, ?, 'image', ?, 'account-1')`,
    );
    for (let index = 0; index < 205; index += 1) {
      insert.run(`broadcast-${index}`, `お知らせ${index}`, 'https://example.com/images/media/guide.png');
    }

    const result = await scanSingleMediaUsage(
      db,
      '2026-08-30T10:00:00.000+09:00',
      { id: 'media-1', r2_key: 'media/guide.png' },
    );

    expect(result).toMatchObject({ scanned: 1, matched: 205 });
    expect(sqlite.prepare(
      `SELECT COUNT(*) AS count FROM media_usages WHERE media_id = 'media-1'`,
    ).get()).toEqual({ count: 205 });
  });

  it('定期走査は予約写真とフォームを含む11回へ分け、1周が終わるまで古い記録を消さない', async () => {
    sqlite.prepare(
      `INSERT INTO templates (id, name, message_type, message_content, line_account_id)
       VALUES ('template-1', '案内', 'image', 'https://example.com/media/guide.png', 'account-1')`,
    ).run();
    sqlite.prepare(
      `INSERT INTO media_usages (media_id, ref_kind, ref_id, scanned_at)
       VALUES ('media-1', 'event', 'deleted-event', '2026-08-01T00:00:00.000')`,
    ).run();

    sqlite.prepare(`INSERT INTO forms (id,name,layout) VALUES ('form-1','ご案内',?)`)
      .run(JSON.stringify({ references: [{ kind: 'image', mediaId: 'media-1' }] }));
    sqlite.prepare(`INSERT INTO form_accounts (form_id,line_account_id) VALUES ('form-1','account-1')`).run();

    for (let index = 0; index < 6; index += 1) {
      const result = await scanMediaUsage(db, `2026-09-0${index + 1}T00:00:00.000`);
      expect(result.cycleCompleted).toBe(false);
    }
    expect(sqlite.prepare(
      `SELECT COUNT(*) AS count FROM media_usages WHERE ref_id = 'deleted-event'`,
    ).get()).toEqual({ count: 1 });

    const queued = await scanMediaUsage(db, '2026-09-07T00:00:00.000');
    expect(queued).toMatchObject({ source: 'webinar', cycleCompleted: false, pruned: 0 });
    expect(sqlite.prepare(
      `SELECT COUNT(*) AS count FROM media_usages WHERE ref_id = 'deleted-event'`,
    ).get()).toEqual({ count: 1 });

    for (const [index, source] of ['booking_menu', 'booking_staff', 'booking_settings'].entries()) {
      const result = await scanMediaUsage(db, `2026-09-${String(index + 8).padStart(2, '0')}T00:00:00.000`);
      expect(result).toMatchObject({ source, cycleCompleted: false, pruned: 0 });
      expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM media_usages WHERE ref_id='deleted-event'`).get()).toEqual({ count: 1 });
    }
    const form = await scanMediaUsage(db, '2026-09-11T00:00:00.000');
    expect(form).toMatchObject({ source: 'form', matched: 1, cycleCompleted: false, pruned: 0 });
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM media_usages WHERE ref_id='deleted-event'`).get()).toEqual({ count: 1 });
    const completed = await scanMediaUsage(db, '2026-09-12T00:00:00.000');

    expect(completed).toMatchObject({ cycleCompleted: true, pruned: 1 });
    expect(sqlite.prepare(
      `SELECT ref_kind, ref_id FROM media_usages ORDER BY ref_kind, ref_id`,
    ).all()).toEqual([{ ref_kind: 'form', ref_id: 'form-1' }, { ref_kind: 'template', ref_id: 'template-1' }]);
    expect(sqlite.prepare(
      `SELECT source_index, last_ref_id, cycle_started_at FROM media_usage_scan_state WHERE id = 1`,
    ).get()).toEqual({
      source_index: 0,
      last_ref_id: '',
      cycle_started_at: '2026-09-12T00:00:00.000',
    });
  });
});
