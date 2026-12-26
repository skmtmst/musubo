import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { R2_KEY_REFERENCE_COLUMNS, RETENTION_TABLES } from '@line-crm/db';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { keyTextForms, processTenantDataPurge as runTenantDataPurge, PURGE_URL_REFERENCES } from './tenant-data-purge.js';
const processTenantDataPurge = (env: Parameters<typeof runTenantDataPurge>[0], options?: Parameters<typeof runTenantDataPurge>[1]) =>
  runTenantDataPurge({ ...env, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, options);

/*
 * 退会後の削除が、統括をまたいで共有している物・止まった統括の後ろの統括・
 * 画像の実体（R2）を正しく扱うこと。
 *
 * 外部キーを有効にした本物の SQLite に当てる。並んで走る別の削除は、
 * 問い合わせを読んだ直後に手を差し込んで再現する。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const at = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();
const NOW = at(0);

type Bucket = R2Bucket & { delete: ReturnType<typeof vi.fn> };

function bucket(objects: Set<string>): Bucket {
  return {
    delete: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    }),
  } as unknown as Bucket;
}

describe('退会後の削除が、共有している物と後ろの統括を守る', () => {
  let sqlite: SqliteD1;

  beforeEach(() => {
    sqlite = createTestD1({ foreignKeys: true });
  });

  function seedTenant(
    id: string,
    state: { planStatus?: string; anchor?: string | null; purgeRequestedAt?: string | null } = {},
  ): void {
    sqlite.raw
      .prepare(`INSERT INTO tenants (id, name, plan_status, retention_anchor_at, purge_requested_at) VALUES (?, ?, ?, ?, ?)`)
      .run(id, `作り物の統括 ${id}`, state.planStatus ?? 'canceled',
        state.anchor === undefined ? at(-120) : state.anchor, state.purgeRequestedAt ?? null);
    sqlite.raw
      .prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
        VALUES (?, ?, ?, 'token', 'secret', ?)`)
      .run(`acc-${id}`, `channel-${id}`, `作り物の店 ${id}`, id);
  }

  function seedFriend(tenant: string, id = `fr-${tenant}`): void {
    sqlite.raw.prepare(`INSERT INTO friends (id, line_user_id, line_account_id) VALUES (?, ?, ?)`)
      .run(id, `U-${id}`, `acc-${tenant}`);
  }

  function seedForm(id: string, tenants: string[], extra: { ogImageUrl?: string } = {}): void {
    sqlite.raw.prepare(`INSERT INTO forms (id, name, og_image_url) VALUES (?, '作り物のフォーム', ?)`)
      .run(id, extra.ogImageUrl ?? null);
    for (const tenant of tenants) {
      sqlite.raw.prepare(`INSERT INTO form_accounts (form_id, line_account_id) VALUES (?, ?)`).run(id, `acc-${tenant}`);
    }
    sqlite.raw.prepare(`INSERT INTO form_capacity_claims (form_id, slot_key, submission_id, created_at) VALUES (?, 'slot', 'sub', ?)`)
      .run(id, NOW);
    sqlite.raw.prepare(`INSERT INTO form_opens (id, form_id) VALUES (?, ?)`).run(`open-${id}`, id);
    sqlite.raw.prepare(`INSERT INTO form_test_tokens (id, form_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`)
      .run(`tok-${id}`, id, `hash-${id}`, at(30));
  }

  function seedWebinar(tenant: string, id: string, formId: string): void {
    sqlite.raw.prepare(`INSERT INTO webinars (id, title, slug, account_id, created_at, updated_at)
      VALUES (?, '作り物の配信', ?, ?, ?, ?)`).run(id, `slug-${id}`, `acc-${tenant}`, NOW, NOW);
    sqlite.raw.prepare(`INSERT INTO webinar_ctas (id, webinar_id, at_seconds, kind, title, button_label, form_id, created_at, updated_at)
      VALUES (?, ?, 10, 'form', '作り物の案内', '申し込む', ?, ?, ?)`).run(`cta-${id}`, id, formId, NOW, NOW);
    sqlite.raw.prepare(`INSERT INTO webinar_editor_settings (webinar_id, registration_form_id, created_at, updated_at)
      VALUES (?, ?, ?, ?)`).run(id, formId, NOW, NOW);
  }

  function count(table: string, where = '1 = 1', ...args: unknown[]): number {
    return (sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...(args as never[])) as { n: number }).n;
  }

  function purgedAt(tenant: string): string | null {
    return (sqlite.raw.prepare('SELECT data_purged_at AS v FROM tenants WHERE id = ?').get(tenant) as { v: string | null }).v;
  }

  function failures(tenant: string): Array<Record<string, unknown>> {
    return (sqlite.raw
      .prepare(`SELECT after_json FROM audit_events WHERE action = 'tenant_data.purge_failed' AND tenant_id = ? ORDER BY rowid`)
      .all(tenant) as { after_json: string }[]).map((row) => JSON.parse(row.after_json));
  }

  async function purgeRuns(env: { IMAGES?: R2Bucket; DB?: D1Database }, runs: number, now = NOW) {
    const results = [];
    for (let run = 0; run < runs; run += 1) {
      results.push(await processTenantDataPurge({ DB: env.DB ?? sqlite.db, IMAGES: env.IMAGES }, { now }));
    }
    return results;
  }

  /** 指定した文を読んだ直後に一度だけ手を差し込む D1。 */
  function onceAfter(match: RegExp, hook: () => void): D1Database {
    const base = sqlite.db;
    let fired = false;
    const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement => {
      if (!match.test(sql)) return statement;
      return new Proxy(statement, {
        get(target, prop, receiver) {
          if (prop === 'bind') return (...args: unknown[]) => wrap(sql, target.bind(...args));
          if (prop === 'all') {
            return async (...args: unknown[]) => {
              const result = await (target.all as (...a: unknown[]) => Promise<unknown>)(...args);
              if (!fired) { fired = true; hook(); }
              return result;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    };
    return new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === 'prepare') return (sql: string) => wrap(sql, target.prepare(sql));
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  test('統括をまたいで使うフォームは、版・枠・開いた記録・試しの鍵まで残し、契約中の配信の案内も残す', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    seedForm('f-shared', ['ended', 'active']);
    seedForm('f-own', ['ended']);
    seedWebinar('active', 'w-active', 'f-shared');

    await purgeRuns({ IMAGES: bucket(new Set()) }, 3);

    expect(failures('ended')).toEqual([]);
    expect(purgedAt('ended')).not.toBeNull();
    expect(count('forms', "id = 'f-shared'")).toBe(1);
    expect(count('form_accounts', "form_id = 'f-shared' AND line_account_id = 'acc-active'")).toBe(1);
    for (const table of ['form_versions', 'form_capacity_claims', 'form_opens', 'form_test_tokens']) {
      expect(count(table, "form_id = 'f-shared'"), table).toBe(1);
      expect(count(table, "form_id = 'f-own'"), `${table} の退会した統括だけの分`).toBe(0);
    }
    expect(count('forms', "id = 'f-own'")).toBe(0);
    expect(count('webinar_ctas', "webinar_id = 'w-active'")).toBe(1);
    expect(count('webinar_editor_settings', "webinar_id = 'w-active' AND registration_form_id = 'f-shared'")).toBe(1);
    // 残したフォームの公開中の版が、消えた版を指していない。
    expect(count('forms', "id = 'f-shared' AND current_published_version_id IN (SELECT id FROM form_versions)")).toBe(1);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('1行も消せずに止まった統括は失敗として残り、3社が詰まっても4社目の削除が進む', async () => {
    for (const [index, tenant] of ['t1', 't2', 't3'].entries()) {
      seedTenant(tenant, { anchor: at(-200 + index) });
      seedFriend(tenant);
      // 文字でない鍵は読んだ値と照らせず、1行も消せない。
      sqlite.raw.prepare(`INSERT INTO imagemap_images (id, line_account_id, r2_key, created_at) VALUES (?, ?, ?, ?)`)
        .run(`img-${tenant}`, `acc-${tenant}`, Buffer.from([1, 2, 3, index]), NOW);
    }
    seedTenant('t4', { anchor: at(-100) });
    seedFriend('t4');

    await purgeRuns({ IMAGES: bucket(new Set()) }, 3);

    for (const tenant of ['t1', 't2', 't3']) {
      expect(failures(tenant).length, tenant).toBeGreaterThan(0);
      expect(failures(tenant).filter(Boolean).at(-1)).toMatchObject({ table: 'imagemap_images', failureCode: 'row_pick_mismatch' });
    }
    expect(purgedAt('t4')).not.toBeNull();
    expect(count('friends', "id = 'fr-t4'")).toBe(0);
  });

  test('画像の片付けの担当の期限が空・読めない時は失効として扱い、削除を進める', async () => {
    for (const [tenant, expires] of [['t1', null], ['t2', 'not-a-date'], ['t3', '']] as const) {
      seedTenant(tenant);
      seedFriend(tenant);
      sqlite.raw.prepare(`INSERT INTO hq_media_cleanup_jobs (id, tenant_id, media_id, kind, subject_id, keys_json, lease_token, lease_expires_at)
        VALUES (?, ?, 'm', 'media', ?, '[]', 'tok', ?)`).run(`job-${tenant}`, tenant, `sub-${tenant}`, expires);
    }

    await purgeRuns({ IMAGES: bucket(new Set()) }, 2);

    for (const tenant of ['t1', 't2', 't3']) {
      expect(purgedAt(tenant), tenant).not.toBeNull();
      expect(count('friends', 'line_account_id = ?', `acc-${tenant}`)).toBe(0);
    }
  });

  test('画像の片付けの担当の期限は、渡された時刻で比べる', async () => {
    seedTenant('ended');
    // 実際の時計では1時間後、渡す時刻（10年後）では過去。
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    sqlite.raw.prepare(`INSERT INTO hq_media_cleanup_jobs (id, tenant_id, media_id, kind, subject_id, keys_json, lease_token, lease_expires_at)
      VALUES ('job-1', 'ended', 'm', 'media', 'sub-1', '[]', 'tok', ?)`).run(expires);

    const results = await purgeRuns({ IMAGES: bucket(new Set()) }, 1, '2036-01-01T00:00:00.000Z');

    expect(results[0].completed).toBe(1);
    expect(count('hq_media_cleanup_jobs')).toBe(0);
  });

  test('画像の片付けが担当中の統括は失敗として後回しにし、後ろの統括の削除が進む', async () => {
    for (const [index, tenant] of ['t1', 't2', 't3'].entries()) {
      seedTenant(tenant, { anchor: at(-200 + index) });
      seedFriend(tenant);
      sqlite.raw.prepare(`INSERT INTO hq_media_cleanup_jobs (id, tenant_id, media_id, kind, subject_id, keys_json, lease_token, lease_expires_at)
        VALUES (?, ?, 'm', 'media', ?, '[]', 'tok', ?)`).run(`job-${tenant}`, tenant, `sub-${tenant}`, at(1));
    }
    seedTenant('t4', { anchor: at(-100) });
    seedFriend('t4');

    await purgeRuns({ IMAGES: bucket(new Set()) }, 2);

    for (const tenant of ['t1', 't2', 't3']) {
      expect(failures(tenant)[0], tenant).toMatchObject({ failureCode: 'media_cleanup_running' });
      expect(count('friends', 'line_account_id = ?', `acc-${tenant}`)).toBe(1);
    }
    expect(purgedAt('t4')).not.toBeNull();
  });

  test('問い合わせの添付・フォームの添付の検査記録・片付け待ちの鍵も、画像の実体まで消す', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    sqlite.raw.prepare(`INSERT INTO hq_support_requests (id, tenant_id, kind, subject, body, attachment_keys)
      VALUES ('req-1', 'ended', 'usage', '作り物の件名', '作り物の本文', '["support/req-1.png","support/shared.png"]')`).run();
    sqlite.raw.prepare(`INSERT INTO hq_support_messages (id, request_id, author_kind, body, attachment_keys)
      VALUES ('msg-1', 'req-1', 'tenant', '作り物の返信', '["support/msg-1.jpg"]')`).run();
    sqlite.raw.prepare(`INSERT INTO media_file_scans (id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes)
      VALUES ('scan-1', 'acc-ended', 'form_file', 'form-uploads/f1/fr1/u1.jpg', 'u1.jpg', 'image/jpeg', 10),
             ('scan-2', 'acc-ended', 'media', 'media-id-not-a-key', 'm.jpg', 'image/jpeg', 10)`).run();
    sqlite.raw.prepare(`INSERT INTO hq_media_cleanup_jobs (id, tenant_id, media_id, kind, subject_id, keys_json)
      VALUES ('job-1', 'ended', 'm', 'media', 'sub-1', '["media/left-by-job.png"]')`).run();
    // 契約中の統括の問い合わせが同じ鍵を使っている物は残す。
    sqlite.raw.prepare(`INSERT INTO hq_support_requests (id, tenant_id, kind, subject, body, attachment_keys)
      VALUES ('req-active', 'active', 'usage', '作り物の件名', '作り物の本文', '["support/shared.png"]')`).run();
    const objects = new Set(['support/req-1.png', 'support/shared.png', 'support/msg-1.jpg',
      'form-uploads/f1/fr1/u1.jpg', 'media/left-by-job.png', 'media-id-not-a-key']);

    await purgeRuns({ IMAGES: bucket(objects) }, 3);

    expect(failures('ended')).toEqual([]);
    expect(purgedAt('ended')).not.toBeNull();
    expect([...objects].sort()).toEqual(['media-id-not-a-key', 'support/shared.png']);
  });

  test('早期削除の要請が未来・読めない・空の時刻なら、保存期限が来るまで消さない', async () => {
    seedTenant('future', { anchor: at(-1), purgeRequestedAt: '2099-01-01T00:00:00+09:00' });
    seedTenant('broken', { anchor: at(-1), purgeRequestedAt: 'not-a-date' });
    seedTenant('empty', { anchor: at(-1), purgeRequestedAt: '' });
    seedTenant('asked', { anchor: at(-1), purgeRequestedAt: at(-1) });
    for (const tenant of ['future', 'broken', 'empty', 'asked']) seedFriend(tenant);

    await purgeRuns({ IMAGES: bucket(new Set()) }, 2);

    for (const tenant of ['future', 'broken', 'empty']) {
      expect(purgedAt(tenant), tenant).toBeNull();
      expect(count('friends', 'line_account_id = ?', `acc-${tenant}`)).toBe(1);
    }
    expect(purgedAt('asked')).not.toBeNull();
  });

  test('残るフォームや全体の設定が住所で使っている画像は、R2 から消さない', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    for (const [id, key] of [['m-form', 'media/shared-url.png'], ['m-campaign', 'media/campaign.png'], ['m-own', 'media/own.png']]) {
      sqlite.raw.prepare(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key)
        VALUES (?, 'acc-ended', 'image', 'a.png', 'image/png', 10, ?)`).run(id, key);
    }
    seedForm('f-shared', ['ended', 'active'], { ogImageUrl: 'https://w.example/images/media/shared-url.png' });
    sqlite.raw.prepare(`INSERT INTO nen_campaign_settings (campaign_key, label, category, title, image_url, created_at, updated_at)
      VALUES ('camp', '作り物', 'column', '作り物', 'https://w.example/images/media%2Fcampaign.png', ?, ?)`).run(NOW, NOW);
    const objects = new Set(['media/shared-url.png', 'media/campaign.png', 'media/own.png']);

    await purgeRuns({ IMAGES: bucket(objects) }, 3);

    expect(failures('ended')).toEqual([]);
    // 残る共有のフォームだけが住所で使う画像は、鍵の台帳として行も残す。全体の設定が使う画像の行は消える。
    expect(sqlite.raw.prepare('SELECT id FROM media ORDER BY id').all()).toEqual([{ id: 'm-form' }]);
    expect([...objects].sort()).toEqual(['media/campaign.png', 'media/shared-url.png']);
  });

  test('同じ鍵を持つ2つの統括を並んで消しても、最後の行と一緒に画像が消える', async () => {
    seedTenant('ended1', { anchor: at(-200) });
    seedTenant('ended2', { anchor: at(-190) });
    for (const tenant of ['ended1', 'ended2']) {
      sqlite.raw.prepare(`INSERT INTO rich_menu_groups (id, account_id, name, chat_bar_text, size) VALUES (?, ?, '作り物', 'メニュー', 'large')`)
        .run(`g-${tenant}`, `acc-${tenant}`);
      sqlite.raw.prepare(`INSERT INTO rich_menu_pages (id, group_id, order_index, name, alias_id, image_r2_key)
        VALUES (?, ?, 0, '作り物', ?, 'shared/race-orphan.png')`).run(`p-${tenant}`, `g-${tenant}`, `alias-${tenant}`);
    }
    const objects = new Set(['shared/race-orphan.png']);
    // ended1 が「ended2 がまだ使う」と読んだ直後に、並んで走る削除が ended2 の行を消す
    // （その削除も「ended1 がまだ使う」と読んで画像を残した後）。
    const db = onceAfter(/purge_key_use/, () => {
      sqlite.raw.prepare(`DELETE FROM rich_menu_pages WHERE id = 'p-ended2'`).run();
    });

    await purgeRuns({ DB: db, IMAGES: bucket(objects) }, 3);

    expect(count('rich_menu_pages')).toBe(0);
    expect([...objects]).toEqual([]);
  });
});

/**
 * R2 へ保存するコードの行き先。鍵を DB の列に残す所は、その列が R2_KEY_REFERENCE_COLUMNS に入っていること。
 * 列に残さない所は理由を書く（退会後の削除では拾えず、REPORT に残る隙として書く）。
 */
const IMAGE_SAVE_SITES: Record<string, { count: number; columns: string[]; notInColumns?: string }> = {
  'routes/hq-support.ts': { count: 2, columns: ['hq_support_requests.attachment_keys', 'hq_support_messages.attachment_keys'] },
  'routes/rich-menu-groups-publication.ts': { count: 1, columns: ['rich_menu_pages.image_r2_key'] },
  'routes/rich-menu-groups-external.ts': { count: 1, columns: ['rich_menu_pages.image_r2_key'] },
  'routes/rich-menu-groups-configuration.ts': { count: 1, columns: ['rich_menu_pages.image_r2_key'] },
  'routes/nen-members-public-handlers.ts': {
    count: 4,
    columns: ['nen_pet_profiles.image_r2_key', 'nen_photo_submissions.r2_key', 'nen_photo_submissions.review_r2_key',
      'nen_photo_submissions.public_r2_key', 'photo_safety_rechecks.original_key'],
  },
  'routes/form-documents.ts': { count: 1, columns: ['form_submission_files.r2_key', 'media_file_scans.subject_id'] },
  'routes/forms-public-intake.ts': { count: 1, columns: ['media_file_scans.subject_id'] },
  'routes/images.ts': { count: 1, columns: [], notInColumns: '汎用の画像。鍵は R2 の付帯情報にだけあり、住所が本文の中に入る' },
  'routes/chat-attachments.ts': {
    count: 3,
    columns: ['broadcast_media_upload_sessions.public_key'],
    notInColumns: '写真の添付は送った本文の住所にだけ入り、受け渡しの控えは DB に鍵が無い',
  },
  'routes/affiliate-payouts.ts': { count: 2, columns: ['affiliate_payout_batches.export_object_key', 'affiliate_statements.pdf_object_key'] },
  'services/instagram.ts': { count: 1, columns: [], notInColumns: 'Instagram へ渡す変換済みの写真。DB に鍵が無い' },
  'services/banner-jobs.ts': {
    count: 2,
    columns: ['media.r2_key', 'media_versions.r2_key'],
    notInColumns: '生成途中の元画像は工程の記録の JSON にだけ入り、完成後に消す',
  },
  'services/imagemap-images.ts': { count: 1, columns: ['imagemap_images.r2_key'] },
  'services/hq-templates/authoring-media.ts': {
    count: 1,
    columns: ['hq_template_owned_r2_keys.object_key'],
    notInColumns: '保存前の素材は本部の型の定義の JSON にだけ入る',
  },
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('画像の鍵の行き先の台帳', () => {
  test('R2 へ保存する全ての所が台帳にあり、鍵を残す列は退会後の削除が見る列に入っている', () => {
    const root = join(import.meta.dirname, '..');
    const found: Record<string, number> = {};
    for (const file of sourceFiles(root)) {
      const hits = readFileSync(file, 'utf8').match(/IMAGES\.put\(/g)?.length ?? 0;
      if (hits > 0) found[relative(root, file)] = hits;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(IMAGE_SAVE_SITES).map(([file, site]) => [file, site.count])));
    expect(Object.values(found).reduce((sum, hits) => sum + hits, 0)).toBe(22);
    const known = new Set(R2_KEY_REFERENCE_COLUMNS.map(({ table, column }) => `${table}.${column}`));
    for (const [file, site] of Object.entries(IMAGE_SAVE_SITES)) {
      for (const column of site.columns) expect(known.has(column), `${file} -> ${column}`).toBe(true);
      if (site.columns.length === 0) expect(site.notInColumns, file).toBeTruthy();
    }
  });

  test('住所で画像を使う列は、残る記録・基盤・共有して残る行を確かめ、残りは統括ごとに消える表だけ', () => {
    expect(PURGE_URL_REFERENCES.checked.map((entry) => entry.table).sort()).toEqual([
      'broadcast_variants', 'broadcasts', 'ec_notification_settings', 'events', 'form_versions', 'forms', 'message_templates',
      'nen_campaign_settings', 'visit_stamp_cards',
    ]);
    for (const table of PURGE_URL_REFERENCES.unchecked) expect(RETENTION_TABLES[table]?.category, table).toBe('purge');
    const checkedColumns = PURGE_URL_REFERENCES.checked.reduce((sum, entry) => sum + entry.columns.length, 0);
    expect({ tables: PURGE_URL_REFERENCES.checked.length + PURGE_URL_REFERENCES.unchecked.length, checkedColumns })
      .toEqual({ tables: 71, checkedColumns: 29 });
  });

  test('住所の中の鍵は、書き換えられた形と private/ を除いた形でも探す', () => {
    expect(keyTextForms('private/hq-media/t/a.png')).toEqual(expect.arrayContaining([
      'private/hq-media/t/a.png', 'hq-media/t/a.png', 'hq-media%2Ft%2Fa.png', 'hq-media\\/t\\/a.png', 'private%2fhq-media%2ft%2fa.png',
    ]));
  });
});
