import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const bootstrapSql = readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8');
const migrationSql = readFileSync(new URL('../migrations/851_hotel_style.sql', import.meta.url), 'utf8');

function preHotelBootstrapSql(): string {
  return bootstrapSql
    .replaceAll(
      "CHECK(style IN ('standard','ec','restaurant','salon','consult','lesson','hotel'))",
      "CHECK(style IN ('standard','ec','restaurant','salon','consult','lesson'))",
    )
    .replaceAll(
      "CHECK(style IN('standard','ec','restaurant','salon','consult','lesson','hotel'))",
      "CHECK(style IN('standard','ec','restaurant','salon','consult','lesson'))",
    );
}

function snapshotMetadata(db: Database.Database) {
  const tables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
  const indexes = db
    .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string; tbl_name: string; sql: string | null }>;
  const triggers = db
    .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name")
    .all() as Array<{ name: string; tbl_name: string; sql: string | null }>;
  const foreignKeys = tables.flatMap((table) =>
    (db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as Array<Record<string, unknown>>).map((fk) => ({
      fromTable: table,
      table: fk.table,
      from: fk.from,
      to: fk.to,
    })),
  );
  return { tables, indexes, triggers, foreignKeys };
}

describe('hotel style schema migration', () => {
  it('preserves existing rows, indexes, foreign keys, and triggers while allowing hotel style', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      db.exec(preHotelBootstrapSql());

      const tenantId = '00000000-0000-4000-8000-000000000001';
      db.prepare(
        "INSERT INTO staff_members (id, name, role, api_key, tenant_id) VALUES ('staff-1', '見本 スタッフ', 'owner', 'test-key-1', ?)",
      ).run(tenantId);

      const existingStyles = ['standard', 'ec', 'restaurant', 'salon', 'consult', 'lesson'] as const;
      for (const [index, style] of existingStyles.entries()) {
        const accountId = `acc-${style}`;
        db.prepare(
          `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
           VALUES (?, ?, ?, 'token', 'secret', ?)`,
        ).run(accountId, `ch-${index}`, `見本 ${style}`, tenantId);
        db.prepare(
          `INSERT INTO account_styles (
            line_account_id, style, answers_json, cards_json, selected_at, settings_json,
            version, updated_at, updated_by, selection_mode, metrics_json, first_selected_at, first_starter_at
          ) VALUES (?, ?, '{"approval":{"mode":"configured"}}', '[{"id":"connection-alert","visible":true}]',
            '2026-10-01T00:00:00.000Z', '{"minimumSample":1}', 2, '2026-10-02T00:00:00.000Z',
            'staff-1', 'configured', '["bookings"]', '2026-10-01T00:00:00.000Z', '2026-10-01T00:05:00.000Z')`,
        ).run(accountId, style);
      }

      db.prepare(
        `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
         VALUES ('acc-hotel', 'ch-hotel', '見本 ホテル', 'token', 'secret', ?)`,
      ).run(tenantId);

      db.prepare(
        `INSERT INTO style_starter_sets (id, tenant_id, style, name, definition_json, auto_insert, version, updated_at, updated_by)
         VALUES ('set-1', ?, 'salon', '見本セット', '{"items":[]}', 1, 1, '2026-10-01T00:00:00.000Z', 'staff-1')`,
      ).run(tenantId);
      db.prepare(
        `INSERT INTO hq_templates (id, tenant_id, template_type, name, created_by, created_at, updated_at)
         VALUES ('tpl-1', ?, 'template', '見本 テンプレート', 'staff-1', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
                ('tpl-2', ?, 'template', '見本 ホテル案内', 'staff-1', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
      ).run(tenantId, tenantId);
      db.prepare(
        `INSERT INTO hq_template_versions (id, template_id, tenant_id, version, definition_json, content_hash, created_by, created_at)
         VALUES ('ver-1', 'tpl-1', ?, 1, '{}', 'hash-1', 'staff-1', '2026-10-01T00:00:00.000Z'),
                ('ver-2', 'tpl-2', ?, 1, '{}', 'hash-2', 'staff-1', '2026-10-01T00:00:00.000Z')`,
      ).run(tenantId, tenantId);
      db.prepare(
        `INSERT INTO style_starter_catalog_items (
          line_account_id, template_id, template_version_id, tenant_id, set_id, set_version,
          style, kind, initiated_by, approved_by, state, created_at, updated_at
        ) VALUES (
          'acc-salon', 'tpl-1', 'ver-1', ?, 'set-1', 1,
          'salon', 'template', 'staff-1', 'staff-1', 'succeeded', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'
        )`,
      ).run(tenantId);

      // Applying before migration rejects 'hotel'.
      expect(() =>
        db
          .prepare("INSERT INTO account_styles (line_account_id, style, updated_at) VALUES ('acc-hotel', 'hotel', '2026-10-03T00:00:00.000Z')")
          .run(),
      ).toThrow(/CHECK/i);

      const rowsBefore = {
        accountStyles: db.prepare('SELECT * FROM account_styles ORDER BY line_account_id').all(),
        catalogItems: db.prepare('SELECT * FROM style_starter_catalog_items ORDER BY line_account_id, template_id').all(),
      };
      const metaBefore = snapshotMetadata(db);
      const accountStyleFksBefore = db.prepare('PRAGMA foreign_key_list("account_styles")').all();
      const catalogFksBefore = db.prepare('PRAGMA foreign_key_list("style_starter_catalog_items")').all();
      const catalogIndexesBefore = db.prepare('PRAGMA index_list("style_starter_catalog_items")').all() as Array<{ name: string; unique: number }>;

      db.pragma('foreign_keys = OFF');
      db.exec(migrationSql);
      db.pragma('foreign_keys = ON');

      expect(db.pragma('foreign_key_check')).toEqual([]);

      const rowsAfter = {
        accountStyles: db.prepare('SELECT * FROM account_styles ORDER BY line_account_id').all(),
        catalogItems: db.prepare('SELECT * FROM style_starter_catalog_items ORDER BY line_account_id, template_id').all(),
      };
      const metaAfter = snapshotMetadata(db);

      expect(rowsAfter).toEqual(rowsBefore);
      expect(metaAfter.tables.length).toBeGreaterThanOrEqual(metaBefore.tables.length);
      expect(metaAfter.indexes.length).toBeGreaterThanOrEqual(metaBefore.indexes.length);
      expect(metaAfter.foreignKeys.length).toBeGreaterThanOrEqual(metaBefore.foreignKeys.length);
      expect(metaAfter.triggers.length).toBeGreaterThanOrEqual(metaBefore.triggers.length);
      expect(metaAfter.indexes).toEqual(metaBefore.indexes);
      expect(metaAfter.foreignKeys).toEqual(metaBefore.foreignKeys);
      expect(metaAfter.triggers).toEqual(metaBefore.triggers);
      expect(db.prepare('PRAGMA foreign_key_list("account_styles")').all()).toEqual(accountStyleFksBefore);
      expect(db.prepare('PRAGMA foreign_key_list("style_starter_catalog_items")').all()).toEqual(catalogFksBefore);
      expect(
        (db.prepare('PRAGMA index_list("style_starter_catalog_items")').all() as Array<{ name: string; unique: number }>).map(
          ({ name, unique }) => ({ name, unique }),
        ),
      ).toEqual(catalogIndexesBefore.map(({ name, unique }) => ({ name, unique })));

      // After migration, 'hotel' inserts succeed on both tables while invalid values remain blocked.
      db.prepare(
        "INSERT INTO account_styles (line_account_id, style, updated_at) VALUES ('acc-hotel', 'hotel', '2026-10-03T00:00:00.000Z')",
      ).run();
      db.prepare(
        `INSERT INTO style_starter_catalog_items (
          line_account_id, template_id, template_version_id, tenant_id, set_id, set_version,
          style, kind, initiated_by, approved_by, state, created_at, updated_at
        ) VALUES (
          'acc-hotel', 'tpl-2', 'ver-2', ?, 'set-1', 1,
          'hotel', 'template', 'staff-1', 'staff-1', 'pending', '2026-10-03T00:00:00.000Z', '2026-10-03T00:00:00.000Z'
        )`,
      ).run(tenantId);

      expect(db.prepare("SELECT style FROM account_styles WHERE line_account_id='acc-hotel'").get()).toEqual({ style: 'hotel' });
      expect(db.prepare("SELECT style FROM style_starter_catalog_items WHERE line_account_id='acc-hotel'").get()).toEqual({ style: 'hotel' });
      expect(() =>
        db.prepare("UPDATE account_styles SET style='invalid' WHERE line_account_id='acc-hotel'").run(),
      ).toThrow(/CHECK/i);
      expect(() =>
        db.prepare("UPDATE style_starter_catalog_items SET style='invalid' WHERE line_account_id='acc-hotel'").run(),
      ).toThrow(/CHECK/i);
    } finally {
      db.close();
    }
  });
});
