import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { createTemplate } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { businessAuditMiddleware } from '../middleware/business-audit.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { contents } from './contents.js';
import { images } from './images.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

vi.mock('../services/file-scan.js', async (original) => ({
  ...await original<typeof import('../services/file-scan.js')>(),
  checkMediaGate: async () => ({ allowed: true }),
  getMediaGateInfo: async () => ({ lineAccountId: 'acc-1', sizeBytes: 100, width: 1, height: 1 }),
}));

/*
 * 使用中の登録メディア・画像を消さない。
 *
 * 本番と同じ順の連鎖（認証→店の範囲→監査→機能→画像→コンテンツ）と実 SQLite で、
 * 画像の住所を持つ列ごとに「使っていれば 409・R2 は触らない」を確かめる。
 * 削除口が見る一覧から列が漏れると、ここのどれかが 200 になって赤くなる。
 */

const OWNER_KEY = 'guard-owner-key';
const MEDIA_ID = '6f1c3b0e-8a52-4c1e-9d7a-2f4b5c6d7e8f';
const KEY = `media/acc-1/${MEDIA_ID}.png`;
const WORKER = 'https://api.example.com';
const PINNED_URL = `${WORKER}/images/${KEY}`;
const LIVE_URL = `${WORKER}/media/${MEDIA_ID}/content`;
const FLAT_KEY = '0b7e2c4a-1d3f-4e5a-8b6c-9d0e1f2a3b4c.png';
const FLAT_URL = `${WORKER}/images/${FLAT_KEY}`;

let testDb: SqliteD1;
let deletedKeys: string[];
let r2Calls: string[];
let r2Fails: boolean;
let onLockClaimed: (() => void) | null;
let imageTenant: string;

function run(sql: string, ...args: unknown[]): void {
  testDb.raw.prepare(sql).run(...args);
}

function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.use('*', tenantScopeMiddleware);
  instance.use('/api/*', businessAuditMiddleware);
  instance.use('/api/*', featureEnforcementMiddleware);
  instance.route('/', images);
  instance.route('/', contents);
  return instance;
}

function environment(): Env['Bindings'] {
  const db = testDb.db;
  const watched = {
    prepare: db.prepare.bind(db),
    batch: async (statements: D1PreparedStatement[]) => {
      const result = await db.batch(statements);
      const claimsLock = statements.some(statement => /'file_deletion_lock'/.test((statement as unknown as { sql?: string }).sql ?? ''));
      if (claimsLock && onLockClaimed) { const hook = onLockClaimed; onLockClaimed = null; hook(); }
      r2Calls.push('db.batch');
      return result;
    },
  } as unknown as D1Database;
  return {
    DB: watched,
    IMAGES: {
      head: async (key: string) => key === FLAT_KEY
        ? { customMetadata: { lineAccountId: 'acc-1', tenantId: imageTenant, ownerStaffId: 'owner-1' } }
        : null,
      get: async () => null,
      delete: async (keys: string | string[]) => {
        r2Calls.push('r2.delete');
        if (r2Fails) throw new Error('R2 unavailable');
        deletedKeys.push(...(Array.isArray(keys) ? keys : [keys]));
      },
    } as unknown as R2Bucket,
    WORKER_URL: WORKER,
    API_KEY: 'env-key-unused',
  } as Env['Bindings'];
}

async function request(path: string, method = 'GET'): Promise<Response> {
  return app().request(path, { method, headers: { Authorization: `Bearer ${OWNER_KEY}` } }, environment());
}

const deleteMedia = () => request(`/api/media/${MEDIA_ID}?accountId=acc-1`, 'DELETE');
const deleteImage = () => request(`/api/images/${FLAT_KEY}?account_id=acc-1`, 'DELETE');
const mediaRow = () => testDb.raw.prepare('SELECT id FROM media WHERE id = ?').get(MEDIA_ID);

async function expectBlocked(res: Response, kind?: string): Promise<void> {
  expect(res.status).toBe(409);
  const body = await res.json() as { code: string; data: { references: Array<{ kind: string }>; usageCount: number } };
  expect(body.code).toBe('media_delete_blocked');
  expect(body.data.usageCount).toBeGreaterThan(0);
  if (kind) expect(body.data.references.map(row => row.kind)).toContain(kind);
  expect(deletedKeys).toEqual([]);
}

async function expectMediaBlocked(kind?: string): Promise<void> {
  await expectBlocked(await deleteMedia(), kind);
  expect(mediaRow()).toBeDefined();
}

beforeEach(() => {
  testDb = createTestD1({ loginPolicy: 'off' });
  deletedKeys = [];
  r2Calls = [];
  r2Fails = false;
  onLockClaimed = null;
  imageTenant = DEFAULT_TENANT_ID;
  run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
    VALUES ('acc-1','ch-1','店1','t','s',?), ('acc-2','ch-2','店2','t','s',?)`, DEFAULT_TENANT_ID, DEFAULT_TENANT_ID);
  run(`INSERT INTO staff_members (id, name, role, api_key, is_active, tenant_id, permission_keys, access_level)
    VALUES ('owner-1','owner','owner',?,1,?,'[]','full')`, OWNER_KEY, DEFAULT_TENANT_ID);
  run(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key, public_url, uploaded_by, created_at)
    VALUES (?, 'acc-1', 'image', 'a.png', 'image/png', 100, ?, NULL, 'owner-1', '2026-09-01T00:00:00.000')`, MEDIA_ID, KEY);
  run(`INSERT INTO media_versions (id, media_id, version_no, r2_key, mime_type, size_bytes, scan_status, created_at, published_at)
    VALUES ('mv-1', ?, 1, ?, 'image/png', 100, 'verified', '2026-09-01T00:00:00.000', '2026-09-01T00:00:00.000')`, MEDIA_ID, KEY);
});

describe('登録メディアの削除：使っていなければ消せる（対照）', () => {
  it('どこにも無ければ 200 で DB の行と R2 の実体を消す', async () => {
    const res = await deleteMedia();
    expect(res.status).toBe(200);
    expect(mediaRow()).toBeUndefined();
    expect(deletedKeys).toEqual([KEY]);
  });
});

describe('登録メディアの削除：絞りに当たっても、画像を使っていない行では止めない（対照）', () => {
  it('今の版・公開中の版・友だちに付いた版などがあっても、画像を使っていなければ消せる', async () => {
    run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id) VALUES ('t-plain','文字だけ','text','{}','acc-1')`);
    run(`INSERT INTO template_versions (id, template_id, version_number, message_type, message_content, effective_from, hq_template_version_id)
      VALUES ('tv-plain','t-plain',1,'text','{}','2099-01-01T00:00:00.000+09:00','hqv-x')`);
    run(`INSERT INTO template_references (id, template_id, template_version_number, consumer_kind, consumer_id, reference_mode) VALUES ('trf-p','t-plain',1,'scenario','sc-p','fixed')`);
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id) VALUES ('sc-p','シナリオ','manual','acc-1')`);
    run(`INSERT INTO scenario_versions (id, scenario_id, version_number, status, steps_snapshot, published_at, created_at, updated_at)
      VALUES ('sv-p','sc-p',1,'published','[]','2026-11-01','2026-11-01','2026-11-01')`);
    run(`INSERT INTO rich_menu_groups (id, account_id, name, chat_bar_text, size) VALUES ('rg-p','acc-1','メニュー','開く','large')`);
    run(`INSERT INTO rich_menu_versions (id, group_id, version_number, status, definition_snapshot, definition_fingerprint) VALUES ('rv-p','rg-p',1,'published','{}','fp-p')`);
    run(`INSERT INTO customer_notification_definitions (id, line_account_id, key, name, category, source_event_type, current_version_id, created_by, updated_by, created_at, updated_at)
      VALUES ('cnd-p','acc-1','k','通知','booking','booking.created','cnv-p','owner-1','owner-1','2026-12-01','2026-12-01')`);
    run(`INSERT INTO customer_notification_versions (id, definition_id, version_number, config_json, line_template_json, published_by, published_at) VALUES ('cnv-p','cnd-p',1,'{}','{}','owner-1','2026-12-01')`);
    run(`INSERT INTO booking_reminders (id, booking_id, kind, scheduled_at, status, retry_key, messages_json) VALUES ('br-p','bk-1','day_before','2099-01-01T00:00:00','failed','rk-p','[]')`);
    const res = await deleteMedia();
    expect(res.status, await res.clone().text()).toBe(200);
    expect(deletedKeys).toEqual([KEY]);
  });
});

describe('登録メディアの削除：使用先の列ごと', () => {
  it('テンプレートの吹き出し（公開）は登録時の記録を消さずに止める', async () => {
    const image = JSON.stringify({ type: 'image', originalContentUrl: PINNED_URL, previewImageUrl: PINNED_URL });
    const template = await createTemplate(testDb.db, {
      name: '複数通', messageType: 'text', messageContent: JSON.stringify({ type: 'text', text: 'こんにちは' }),
      messageBubblesJson: JSON.stringify([{ type: 'text', text: '1通目' }, JSON.parse(image)]), lineAccountId: 'acc-1',
    });
    const ledger = () => testDb.raw.prepare(`SELECT ref_id FROM media_usages WHERE media_id = ?`).all(MEDIA_ID);
    expect(ledger()).toEqual([{ ref_id: template.id }]);
    await expectMediaBlocked('template');
    expect(ledger()).toEqual([{ ref_id: template.id }]);
  });

  it('テンプレートの吹き出し（下書き）と版の吹き出し', async () => {
    run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id, draft_message_bubbles_json)
      VALUES ('t-draft','下書き','text','{}','acc-1',?)`, JSON.stringify([{ type: 'image', originalContentUrl: LIVE_URL }]));
    await expectMediaBlocked('template');
    run(`UPDATE templates SET draft_message_bubbles_json = NULL`);
    run(`INSERT INTO template_versions (id, template_id, version_number, message_type, message_content, message_bubbles_json, hq_template_version_id)
      VALUES ('tv-1','t-draft',1,'text','{}',?,'hqv-1')`, JSON.stringify([{ type: 'image', originalContentUrl: PINNED_URL }]));
    await expectMediaBlocked('template');
  });

  it('統括から写さず、固定の参照も予約も無い過去の版は使用中に数えない', async () => {
    run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id, published_version) VALUES ('t-1','履歴','text','{}','acc-1',2)`);
    run(`INSERT INTO template_versions (id, template_id, version_number, message_type, message_content, message_bubbles_json)
      VALUES ('tv-1','t-1',1,'text','{}',?)`, JSON.stringify([{ type: 'image', originalContentUrl: PINNED_URL }]));
    expect((await deleteMedia()).status).toBe(200);
  });

  it('送り手のアイコン（ID と URL）と、送り手の控え', async () => {
    run(`INSERT INTO line_senders (id, account_id, name, icon_media_id, icon_url, visibility, status, version, created_by, updated_at, idempotency_key, request_json)
      VALUES ('snd-1','acc-1','店長',?,NULL,'all','active',1,'owner-1','2026-12-01','idem-1','{}')`, MEDIA_ID);
    await expectMediaBlocked('line_sender');
    run(`UPDATE line_senders SET icon_media_id = NULL, icon_url = ?`, PINNED_URL);
    await expectMediaBlocked('line_sender');
    run(`DELETE FROM line_senders`);
    run(`INSERT INTO broadcasts (id, title, message_type, message_content, line_account_id, sender_snapshot_json)
      VALUES ('b-1','配信','text','{}','acc-1',?)`, JSON.stringify({ name: '店長', iconUrl: PINNED_URL }));
    await expectMediaBlocked('broadcast');
  });

  it('会社のロゴは止め、ロゴの設定も空にしない', async () => {
    run(`UPDATE tenants SET logo_media_id = ? WHERE id = ?`, MEDIA_ID, DEFAULT_TENANT_ID);
    testDb.raw.pragma('foreign_keys = ON');
    await expectMediaBlocked('company_logo');
    expect(testDb.raw.prepare('SELECT logo_media_id FROM tenants WHERE id = ?').get(DEFAULT_TENANT_ID)).toEqual({ logo_media_id: MEDIA_ID });
  });

  it('Google の投稿（添付・元画像・Instagram の追加画像・Instagram の画像）', async () => {
    run(`INSERT INTO rt_organizations (id, account_id, name) VALUES ('org-1','acc-1','店')`);
    run(`INSERT INTO rt_stores (id, organization_id, name, code, line_account_id) VALUES ('st-1','org-1','本店','s1','acc-1')`);
    const insertPost = (media: string, instagram: string | null) => {
      run('DELETE FROM rt_google_posts');
      run(`INSERT INTO rt_google_posts (id, store_id, kind, summary, media_json, instagram_media_id, publish_mode, status)
        VALUES ('gp-1','st-1','standard','お知らせ',?,?,'scheduled','scheduled')`, media, instagram);
    };
    for (const media of [
      JSON.stringify({ media: [{ mediaId: MEDIA_ID }] }),
      JSON.stringify({ media: [], originals: { coverMediaId: MEDIA_ID } }),
      JSON.stringify({ media: [], instagramExtras: [{ mediaId: MEDIA_ID }] }),
    ]) {
      insertPost(media, null);
      await expectMediaBlocked('google_post');
    }
    insertPost('{"media":[]}', MEDIA_ID);
    await expectMediaBlocked('google_post');
  });

  it('予約スタッフの顔写真（URL）', async () => {
    run(`INSERT INTO staff (id, line_account_id, name, display_name, profile_image_url)
      VALUES ('stf-1','acc-1','山田','山田',?)`, `${PINNED_URL}?w=200`);
    await expectMediaBlocked('booking_staff');
  });

  it('フォームの共有画像と送信後の文（本体と公開版）', async () => {
    run(`INSERT INTO forms (id, name, fields, og_image_url) VALUES ('f-1','アンケート','[]',?)`, PINNED_URL);
    run(`INSERT INTO form_accounts (form_id, line_account_id) VALUES ('f-1','acc-1')`);
    await expectMediaBlocked('form');
    run(`UPDATE forms SET og_image_url = NULL, on_submit_message_type = 'flex', on_submit_message_content = ?`,
      JSON.stringify({ type: 'bubble', hero: { type: 'image', url: LIVE_URL } }));
    await expectMediaBlocked('form');
    run(`UPDATE forms SET on_submit_message_content = NULL`);
    run(`INSERT INTO form_versions (id, form_id, version_number, source_content_revision, name, fields, layout, og_image_url, status, save_to_metadata, published_at, created_at)
      VALUES ('fv-1','f-1',9,99,'アンケート','[]','[]',?,'published',0,'2026-12-01','2026-12-01')`, PINNED_URL);
    run(`UPDATE forms SET current_published_version_id = 'fv-1'`);
    await expectMediaBlocked('form');
  });

  it('予約した1対1の送信（送る前だけ）', async () => {
    run(`INSERT INTO scheduled_chat_sends (id, friend_id, line_account_id, staff_id, message_type, content, idempotency_key, scheduled_at, status, created_at, updated_at)
      VALUES ('sc-1','fr-1','acc-1','owner-1','image',?,'idem-sc','2099-01-01T00:00:00','scheduled','2026-12-01','2026-12-01')`,
    JSON.stringify({ originalContentUrl: PINNED_URL, previewImageUrl: PINNED_URL }));
    await expectMediaBlocked('scheduled_chat_send');
    run(`UPDATE scheduled_chat_sends SET status = 'sent'`);
    expect((await deleteMedia()).status).toBe(200);
  });

  it('一斉配信の下書きの途中保存', async () => {
    run(`INSERT INTO broadcasts (id, title, message_type, message_content, line_account_id, status, draft_payload_json)
      VALUES ('b-draft','下書き','text','{}','acc-1','draft',?)`, JSON.stringify({ messages: [{ type: 'image', originalContentUrl: LIVE_URL }] }));
    await expectMediaBlocked('broadcast');
  });

  it('配った時点の控え（クーポン）', async () => {
    run(`INSERT INTO coupon_receipts (id, line_account_id, asset_id, friend_id, source, asset_name, payload_snapshot, created_at, received_at)
      VALUES ('cr-1','acc-1','as-1','fr-1','broadcast','クーポン',?,'2026-12-01','2026-12-01')`, JSON.stringify({ imageUrl: PINNED_URL }));
    await expectMediaBlocked('coupon_receipt');
  });

  it.each([
    ['mileage_reward', `INSERT INTO mileage_rewards (id, line_account_id, program_id, name, image_url, reward_kind, status) VALUES ('mr-1','acc-1','pg-1','特典',?,'coupon','published')`],
    ['nen_campaign', `INSERT INTO nen_campaign_settings (campaign_key, label, category, trigger_event, title, image_url, created_at, updated_at) VALUES ('ck','誕生日','birthday','birthday','おめでとう',?,'2026-12-01','2026-12-01')`],
    ['tracked_link', `INSERT INTO tracked_links (id, name, original_url, og_image_url, line_account_id) VALUES ('tl-1','リンク','https://example.com',?,'acc-1')`],
    ['line_account', `UPDATE line_accounts SET og_default_image_url = ? WHERE id = 'acc-1'`],
    ['ec_notification', `INSERT INTO ec_notification_account_settings (line_account_id, event_type, image_url, created_at, updated_at) VALUES ('acc-1','order_paid',?,'2026-12-01','2026-12-01')`],
    ['booking_menu', `INSERT INTO menus (id, line_account_id, name, duration_minutes, base_price, image_url) VALUES ('mn-1','acc-1','カット',30,1000,?)`],
  ])('%s の画像の列', async (kind, sql) => {
    run(sql, PINNED_URL);
    await expectMediaBlocked(kind);
  });
});

describe('登録メディアの削除：送る前の物だけを数える列', () => {
  it('一斉配信の出し分け（A/B）の中身', async () => {
    run(`INSERT INTO broadcasts (id, title, message_type, message_content, line_account_id) VALUES ('b-ab','出し分け','text','{}','acc-1')`);
    run(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at) VALUES ('bv-1','b-ab','B',?,'2026-12-01')`,
      JSON.stringify([{ type: 'image', originalContentUrl: PINNED_URL }]));
    await expectMediaBlocked('broadcast');
  });

  it('予約のリマインドは送る前だけ止め、送った後は止めない', async () => {
    run(`INSERT INTO booking_reminders (id, booking_id, kind, scheduled_at, status, retry_key, messages_json)
      VALUES ('br-1','bk-1','day_before','2099-01-01T00:00:00','pending','rk-1',?)`, JSON.stringify([{ type: 'image', originalContentUrl: PINNED_URL }]));
    await expectMediaBlocked('scheduled_notice');
    run(`UPDATE booking_reminders SET status = 'sent'`);
    expect((await deleteMedia()).status).toBe(200);
  });
});

describe('登録メディアの削除：絞りで見落とさない（止めても戻せる・固定して使う・再送する）', () => {
  const IMAGE = () => JSON.stringify([{ type: 'image', originalContentUrl: PINNED_URL }]);
  const pastTemplateVersion = () => {
    run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id, published_version) VALUES ('t-fix','固定','text','{}','acc-1',2)`);
    run(`INSERT INTO template_versions (id, template_id, version_number, message_type, message_content, message_bubbles_json)
      VALUES ('tv-fix','t-fix',1,'text','{}',?)`, IMAGE());
  };

  it('利用先が版を固定して使うテンプレートの版', async () => {
    pastTemplateVersion();
    run(`INSERT INTO template_references (id, template_id, template_version_number, consumer_kind, consumer_id, reference_mode)
      VALUES ('trf-1','t-fix',1,'scenario','sc-any','fixed')`);
    await expectMediaBlocked('template');
    // 最新を使う参照に変えれば、過去の版は使っていない。
    run(`UPDATE template_references SET reference_mode = 'latest'`);
    expect((await deleteMedia()).status).toBe(200);
  });

  it('テンプレートの今の版（公開中の番号の版）', async () => {
    pastTemplateVersion();
    run(`UPDATE templates SET published_version = 1`);
    await expectMediaBlocked('template');
  });

  it('これから効く予約のテンプレートの版', async () => {
    pastTemplateVersion();
    run(`UPDATE template_versions SET effective_from = '2099-01-01T00:00:00.000+09:00'`);
    await expectMediaBlocked('template');
    run(`UPDATE template_versions SET effective_from = '2000-01-01T00:00:00.000+09:00'`);
    expect((await deleteMedia()).status).toBe(200);
  });

  it('再送を待つお客さま通知が指す古い版は止め、送り終えれば止めない', async () => {
    run(`INSERT INTO customer_notification_definitions (id, line_account_id, key, name, category, source_event_type, current_version_id, created_by, updated_by, created_at, updated_at)
      VALUES ('cnd-1','acc-1','k','予約の確認','booking','booking.created','cnv-2','owner-1','owner-1','2026-12-01','2026-12-01')`);
    run(`INSERT INTO customer_notification_versions (id, definition_id, version_number, config_json, line_template_json, published_by, published_at) VALUES
      ('cnv-1','cnd-1',1,'{}',?,'owner-1','2026-11-01'), ('cnv-2','cnd-1',2,'{}','{}','owner-1','2026-12-01')`, JSON.stringify({ image: PINNED_URL }));
    run(`INSERT INTO notification_instances (id, line_account_id, audience_type, definition_id, definition_version_id, source_event_type, source_event_id, dedupe_key, created_at, updated_at)
      VALUES ('ni-1','acc-1','customer','cnd-1','cnv-1','booking.created','ev-1','dk-1','2026-11-01','2026-11-01')`);
    run(`INSERT INTO notification_deliveries (id, line_account_id, instance_id, audience_type, recipient_type, recipient_id, channel, idempotency_key, status, retryable, queued_at, updated_at)
      VALUES ('nd-1','acc-1','ni-1','customer','friend','fr-1','line','idem-nd','retry_wait',1,'2026-11-01','2026-11-01')`);
    await expectMediaBlocked('customer_notification');
    run(`UPDATE notification_deliveries SET status = 'provider_accepted', retryable = 0`);
    const done = await deleteMedia();
    expect(done.status, await done.clone().text()).toBe(200);
  });

  it('友だちに付いているリッチメニューのしまった版は止める', async () => {
    run(`INSERT INTO rich_menu_groups (id, account_id, name, chat_bar_text, size) VALUES ('rg-1','acc-1','メニュー','開く','large')`);
    run(`INSERT INTO rich_menu_versions (id, group_id, version_number, status, definition_snapshot, definition_fingerprint)
      VALUES ('rv-old','rg-1',1,'archived',?,'fp-1')`, JSON.stringify({ pages: [{ imageUrl: PINNED_URL }] }));
    expect((await deleteMedia()).status).toBe(200);
    run(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key, public_url, uploaded_by, created_at)
      VALUES (?, 'acc-1', 'image', 'a.png', 'image/png', 100, ?, NULL, 'owner-1', '2026-09-01T00:00:00.000')`, MEDIA_ID, KEY);
    deletedKeys = [];
    run(`INSERT INTO friends (id, line_user_id, line_account_id) VALUES ('fr-rm','U-rm','acc-1')`);
    run(`INSERT INTO rich_menu_assignments (id, friend_id, line_account_id, group_id, version_id, line_richmenu_id, reason_kind, assigned_at, updated_at)
      VALUES ('ra-1','fr-rm','acc-1','rg-1','rv-old','richmenu-1','manual','2026-12-01','2026-12-01')`);
    await expectMediaBlocked('rich_menu');
  });

  it('消しても戻せる自動応答', async () => {
    run(`INSERT INTO auto_replies (id, keyword, match_type, response_type, response_content, line_account_id, deleted_at)
      VALUES ('ar-del','画像','exact','image',?,'acc-1','2026-12-01')`, JSON.stringify({ originalContentUrl: PINNED_URL }));
    await expectMediaBlocked('auto_reply');
  });

  it('消しても戻せるリマインド', async () => {
    run(`INSERT INTO reminders (id, name, line_account_id, deleted_at) VALUES ('rm-del','前日','acc-1','2026-12-01')`);
    run(`INSERT INTO reminder_steps (id, reminder_id, offset_minutes, message_type, message_content) VALUES ('rs-1','rm-del',0,'image',?)`,
      JSON.stringify({ originalContentUrl: PINNED_URL }));
    await expectMediaBlocked('reminder');
  });

  it('止めても公開し直せる AI 応答の答え', async () => {
    run(`INSERT INTO qa_entries (id, account_id, questions_json, answer_messages_json, status, created_by, updated_at, idempotency_key)
      VALUES ('qa-1','acc-1','["営業時間"]',?,'stopped','owner-1','2026-12-01','idem-qa')`, IMAGE());
    await expectMediaBlocked('ai_answer');
  });

  it('失敗して再送を待つ予約のリマインド', async () => {
    run(`INSERT INTO booking_reminders (id, booking_id, kind, scheduled_at, status, retry_key, messages_json)
      VALUES ('br-f','bk-1','day_before','2099-01-01T00:00:00','failed','rk-f',?)`, IMAGE());
    await expectMediaBlocked('scheduled_notice');
    run(`UPDATE booking_reminders SET status = 'failed_permanent'`);
    expect((await deleteMedia()).status).toBe(200);
  });

  it('失敗して再送を待つ NEN の配信', async () => {
    run(`INSERT INTO nen_delivery_jobs (id, campaign_key, friend_id, source_key, payload, scheduled_at, status, line_account_id, created_at, updated_at)
      VALUES ('nj-1','birthday','fr-1','sk-1',?,'2099-01-01','failed','acc-1','2026-12-01','2026-12-01')`, JSON.stringify({ messages: JSON.parse(IMAGE()) }));
    await expectMediaBlocked('scheduled_notice');
  });

  it('途中の友だちが固定して使う、退いたシナリオの版', async () => {
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id) VALUES ('sc-r','シナリオ','manual','acc-1')`);
    run(`INSERT INTO scenario_versions (id, scenario_id, version_number, status, steps_snapshot, published_at, created_at, updated_at)
      VALUES ('sv-old','sc-r',1,'retired',?,'2026-11-01','2026-11-01','2026-11-01')`, JSON.stringify([{ messageContent: JSON.stringify({ originalContentUrl: PINNED_URL }) }]));
    expect((await deleteMedia()).status).toBe(200);
    run(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key, public_url, uploaded_by, created_at)
      VALUES (?, 'acc-1', 'image', 'a.png', 'image/png', 100, ?, NULL, 'owner-1', '2026-09-01T00:00:00.000')`, MEDIA_ID, KEY);
    deletedKeys = [];
    run(`INSERT INTO friends (id, line_user_id, line_account_id) VALUES ('fr-s','U-s','acc-1')`);
    run(`INSERT INTO friend_scenarios (id, friend_id, scenario_id, status, published_version_id) VALUES ('fs-1','fr-s','sc-r','active','sv-old')`);
    await expectMediaBlocked('scenario_step');
  });

  it('アカウントの列が無い定型文は、使っている計測リンクのアカウントで名前を見せる', async () => {
    run(`INSERT INTO message_templates (id, name, message_type, message_content) VALUES ('mt-1','はじめの案内','text',?)`, JSON.stringify({ url: PINNED_URL }));
    run(`INSERT INTO tracked_links (id, name, original_url, line_account_id, intro_template_id) VALUES ('tl-mt','リンク','https://example.com','acc-1','mt-1')`);
    const res = await deleteMedia();
    expect(res.status).toBe(409);
    const body = await res.json() as { data: { references: Array<{ kind: string; name: string | null; state: string }> } };
    expect(body.data.references).toContainEqual(expect.objectContaining({ kind: 'template', name: 'はじめの案内', state: 'available' }));
  });
});

describe('登録メディアの削除：書き方の違い', () => {
  const template = (content: string) => run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id)
    VALUES ('t-1','画像','image',?,'acc-1')`, content);

  it.each([
    ['JSON の \\/', JSON.stringify({ url: PINNED_URL }).replaceAll('/', '\\/')],
    ['大文字の %2F', JSON.stringify({ url: PINNED_URL.replace(/\//g, '%2F') })],
    ['小文字の %2f', JSON.stringify({ url: PINNED_URL.replace(/\//g, '%2f') })],
    ['ライブ参照の %2F', JSON.stringify({ url: LIVE_URL.replace(/\//g, '%2F') })],
    ['大きさ付き', JSON.stringify({ url: `${PINNED_URL}?w=400` })],
  ])('%s でも見つける', async (_label, content) => {
    template(content);
    await expectMediaBlocked('template');
  });

  it('新しい列の \\/ も見つける', async () => {
    run(`INSERT INTO staff (id, line_account_id, name, display_name, profile_image_url)
      VALUES ('stf-1','acc-1','山田','山田',?)`, PINNED_URL.replaceAll('/', '\\/'));
    await expectMediaBlocked('booking_staff');
  });
});

describe('登録メディアの削除：確かめられない時と競合', () => {
  it('使用先の表を読めなければ 409（未確認）で消さない', async () => {
    testDb.raw.exec('ALTER TABLE line_senders RENAME TO unavailable_line_senders');
    const res = await deleteMedia();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'media_delete_unverified' });
    expect(deletedKeys).toEqual([]);
    expect(mediaRow()).toBeDefined();
  });

  it('確かめた後・占有した直後に使われ始めたら、占有の中でもう一度確かめて止める', async () => {
    onLockClaimed = () => run(`INSERT INTO staff (id, line_account_id, name, display_name, profile_image_url)
      VALUES ('stf-late','acc-1','後から','後から',?)`, PINNED_URL);
    const res = await deleteMedia();
    expect(res.status).toBe(409);
    expect(deletedKeys).toEqual([]);
    expect(mediaRow()).toBeDefined();
    // 占有を外しているので、使用先を外せば次は消せる。
    run(`DELETE FROM staff`);
    expect((await deleteMedia()).status).toBe(200);
  });

  it('R2 の実体を消すのは DB の行を消す処理の後（最後）', async () => {
    const res = await deleteMedia();
    expect(res.status).toBe(200);
    const lastDb = r2Calls.lastIndexOf('db.batch');
    expect(r2Calls.indexOf('r2.delete')).toBeGreaterThan(lastDb);
  });

  it('DB の行を消せなければ 503 で、R2 の実体に触れない', async () => {
    onLockClaimed = () => run(`CREATE TRIGGER media_delete_fails BEFORE DELETE ON media BEGIN SELECT RAISE(ABORT, 'D1 unavailable'); END`);
    const res = await deleteMedia();
    expect(res.status).toBe(503);
    expect(r2Calls).not.toContain('r2.delete');
    expect(mediaRow()).toBeDefined();
  });
});

type SharedCase = [label: string, seed: (url: string) => void, kind: string, state: 'available' | 'unavailable'];

/* 登録メディアと上げた画像の2つの削除口で、同じ使用先を同じように止める。 */
const SHARED_CASES: SharedCase[] = [
  ['ほかのアカウントの自動応答', url => run(`INSERT INTO auto_replies (id, keyword, match_type, response_type, response_content, line_account_id)
    VALUES ('ar-x','画像','exact','image',?,'acc-2')`, JSON.stringify({ originalContentUrl: url })), 'auto_reply', 'unavailable'],
  ['全アカウント共通の自動応答', url => run(`INSERT INTO auto_replies (id, keyword, match_type, response_type, response_content, line_account_id)
    VALUES ('ar-all','画像','exact','image',?,NULL)`, JSON.stringify({ originalContentUrl: url })), 'auto_reply', 'available'],
  ['どのアカウントにも付いていない来店スタンプ', url => run(`INSERT INTO visit_stamp_cards (id, tenant_id, name, settings_json) VALUES ('vc-x',?,'スタンプ',?)`,
    DEFAULT_TENANT_ID, JSON.stringify({ backgroundUrl: url })), 'visit_stamp_card', 'unavailable'],
  ['ほかのアカウントの来店スタンプ', url => {
    run(`INSERT INTO visit_stamp_cards (id, tenant_id, name, settings_json) VALUES ('vc-y',?,'スタンプ',?)`, DEFAULT_TENANT_ID, JSON.stringify({ backgroundUrl: url }));
    run(`INSERT INTO visit_stamp_card_accounts (card_id, line_account_id) VALUES ('vc-y','acc-2')`);
  }, 'visit_stamp_card', 'unavailable'],
  ['画像以外の種類の共通情報', url => run(`INSERT INTO common_vars (id, name, var_key, type, value, line_account_id) VALUES ('cv-t','案内','guide','text',?,'acc-1')`,
    `ここを見てください ${url}`), 'common_var', 'available'],
  ['ほかのアカウントの共通情報', url => run(`INSERT INTO common_vars (id, name, var_key, type, value, line_account_id) VALUES ('cv-x','画像','img','image',?,'acc-2')`,
    url), 'common_var', 'unavailable'],
  ['レシピの内訳', url => run(`INSERT INTO recipes (id, name, purpose, creates_summary, items_json, created_at, updated_at)
    VALUES ('rc-1','はじめの型','集客','テンプレート1件',?,'2026-12-01','2026-12-01')`, JSON.stringify([{ config: { messageContent: JSON.stringify({ originalContentUrl: url }) } }])), 'recipe', 'available'],
  ['止めている送り手のアイコン', url => run(`INSERT INTO line_senders (id, account_id, name, icon_url, visibility, status, version, created_by, updated_at, idempotency_key, request_json)
    VALUES ('snd-off','acc-1','休み中',?,'all','inactive',1,'owner-1','2026-12-01','idem-off','{}')`, url), 'line_sender', 'available'],
  ['自分とほかのアカウントの両方で配ったクーポン（ほかのアカウントが後）', url => {
    for (const account of ['acc-1', 'acc-2']) {
      run(`INSERT INTO coupon_receipts (id, line_account_id, asset_id, friend_id, source, asset_name, payload_snapshot, created_at, received_at)
        VALUES (?,?,'as-both',?,'broadcast','クーポン',?,'2026-12-01','2026-12-01')`, `cr-${account}`, account, `fr-${account}`, JSON.stringify({ imageUrl: url }));
    }
  }, 'coupon_receipt', 'available'],
  ['自分とほかのアカウントの両方で配ったクーポン（ほかのアカウントが先）', url => {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES ('acc-0','ch-0','店0','t','s',?)`, DEFAULT_TENANT_ID);
    for (const account of ['acc-0', 'acc-1']) {
      run(`INSERT INTO coupon_receipts (id, line_account_id, asset_id, friend_id, source, asset_name, payload_snapshot, created_at, received_at)
        VALUES (?,?,'as-both',?,'broadcast','クーポン',?,'2026-12-01','2026-12-01')`, `cr-${account}`, account, `fr-${account}`, JSON.stringify({ imageUrl: url }));
    }
  }, 'coupon_receipt', 'available'],
  ['自分とほかのアカウントの流入経路・計測リンクで使う定型文（ほかのアカウントが先）', url => {
    run(`INSERT INTO message_templates (id, name, message_type, message_content) VALUES ('mt-s','共有の案内','text',?)`, JSON.stringify({ url }));
    run(`INSERT INTO tracked_links (id, name, original_url, line_account_id, intro_template_id) VALUES ('tl-a','リンクA','https://example.com','acc-2','mt-s')`);
    run(`INSERT INTO tracked_links (id, name, original_url, line_account_id, intro_template_id) VALUES ('tl-b','リンクB','https://example.com','acc-1','mt-s')`);
  }, 'template', 'available'],
  ['全アカウント共通の自動応答の版', url => {
    run(`INSERT INTO auto_replies (id, keyword, match_type, response_type, response_content, line_account_id) VALUES ('ar-gv','画像','exact','text','{}',NULL)`);
    run(`INSERT INTO auto_reply_versions (id, auto_reply_id, version_number, line_account_id, definition_snapshot, status, created_at)
      VALUES ('arv-g','ar-gv',1,NULL,?,'published','2026-12-01')`, JSON.stringify({ image: url }));
  }, 'auto_reply', 'available'],
  ['公開中のマイルのたまる条件', url => {
    run(`INSERT INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('pg-r','r','プログラム','2026-12-01','2026-12-01')`);
    run(`INSERT INTO mileage_rules (id, program_id, name, event_type, amount, line_account_id, created_at, updated_at)
      VALUES ('rule-1','pg-r','来店','visit',1,'acc-1','2026-12-01','2026-12-01')`);
    run(`INSERT INTO mileage_earning_rule_published_versions (id, rule_id, version_number, content_json, published_at)
      VALUES ('rv-1','rule-1',1,?,'2026-12-01')`, JSON.stringify({ imageUrl: url }));
  }, 'mileage_reward', 'available'],
];

describe.each([
  ['登録メディア（DELETE /api/media/:id）', () => deleteMedia(), PINNED_URL],
  ['上げた画像（DELETE /api/images/:key）', () => deleteImage(), FLAT_URL],
] as const)('%s：両方の削除口で同じ判定', (_endpoint, remove, url) => {
  it.each(SHARED_CASES)('%s', async (_label, seed, kind, state) => {
    seed(url);
    const res = await remove();
    expect(res.status).toBe(409);
    const text = await res.text();
    const body = JSON.parse(text) as { code: string; data: { references: Array<{ kind: string; state: string; name: string | null; href: string | null }> } };
    expect(body.code).toBe('media_delete_blocked');
    const row = body.data.references.find(reference => reference.kind === kind);
    expect(row).toMatchObject({ state });
    if (state === 'unavailable') expect(row).toMatchObject({ name: null, href: null });
    else expect(row?.name).toBeTruthy();
    // ほかのアカウントを指す手がかり（ID・名前）を返さない。
    expect(text).not.toContain('acc-2');
    expect(text).not.toContain('店2');
    expect(deletedKeys).toEqual([]);
  });
});

describe('削除の影響の一覧（GET /api/media/:id/delete-impact）：台帳の使用先', () => {
  it('台帳に載ったほかのアカウントのテンプレートも ID を伏せる', async () => {
    run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id) VALUES ('t-other-secret','別店の型','image',?,'acc-2')`,
      JSON.stringify({ originalContentUrl: PINNED_URL }));
    const res = await request(`/api/media/${MEDIA_ID}/delete-impact?accountId=acc-1`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as { data: { canDelete: boolean; references: Array<Record<string, unknown>> } };
    expect(body.data.canDelete).toBe(false);
    expect(body.data.references).toContainEqual(expect.objectContaining({ kind: 'template', state: 'unavailable', name: null, href: null, refId: null }));
    expect(text).not.toContain('t-other-secret');
    expect(text).not.toContain('別店の型');
  });
});

describe('削除の影響の一覧（GET /api/media/:id/delete-impact）', () => {
  it('ほかのアカウントの使用先は ID も伏せ、「別のアカウントで使用中」だけを返す', async () => {
    run(`UPDATE line_accounts SET icon_url = ? WHERE id = 'acc-2'`, PINNED_URL);
    const res = await request(`/api/media/${MEDIA_ID}/delete-impact?accountId=acc-1`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as { data: { canDelete: boolean; references: Array<Record<string, unknown>> } };
    expect(body.data.canDelete).toBe(false);
    expect(body.data.references).toContainEqual(expect.objectContaining({ kind: 'line_account', state: 'unavailable', name: null, href: null, refId: null }));
    expect(text).not.toContain('acc-2');
    expect(text).not.toContain('店2');
  });
});

describe('汎用の画像の削除（DELETE /api/images/:key）', () => {
  it('使っていなければ消せる（対照）', async () => {
    const res = await deleteImage();
    expect(res.status).toBe(200);
    expect(deletedKeys).toEqual([FLAT_KEY]);
  });

  it.each([
    ['visit_stamp_card', () => {
      run(`INSERT INTO visit_stamp_cards (id, tenant_id, name, settings_json) VALUES ('vc-1',?,'スタンプ',?)`, DEFAULT_TENANT_ID, JSON.stringify({ backgroundUrl: FLAT_URL }));
      run(`INSERT INTO visit_stamp_card_accounts (card_id, line_account_id) VALUES ('vc-1','acc-1')`);
    }],
    ['auto_reply', () => {
      run(`INSERT INTO auto_replies (id, keyword, match_type, response_type, response_content, line_account_id)
        VALUES ('ar-1','画像','exact','image',?,'acc-1')`, JSON.stringify({ originalContentUrl: FLAT_URL }));
    }],
    ['event', () => run(`INSERT INTO events (id, name, og_image_url, line_account_id) VALUES ('ev-1','イベント',?,'acc-1')`, FLAT_URL)],
    ['scenario_step', () => {
      run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id) VALUES ('sc-1','シナリオ','manual','acc-1')`);
      run(`INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content) VALUES ('ss-1','sc-1',0,'image',?)`,
        JSON.stringify({ originalContentUrl: FLAT_URL }).replaceAll('/', '\\/'));
    }],
    ['line_account', () => run(`UPDATE line_accounts SET icon_url = ? WHERE id = 'acc-1'`, FLAT_URL)],
    ['nen_column', () => run(`INSERT INTO nen_columns (id, slug, title, article_url, image_url, line_account_id, created_at, updated_at) VALUES ('nc-1','col','コラム','https://example.com/a',?,'acc-1','2026-12-01','2026-12-01')`, FLAT_URL)],
    ['booking_staff', () => run(`INSERT INTO staff (id, line_account_id, name, display_name, profile_image_url) VALUES ('stf-1','acc-1','山田','山田',?)`, FLAT_URL)],
  ])('%s で使っていれば 409 で消さない', async (kind, seed) => {
    seed();
    await expectBlocked(await deleteImage(), kind);
  });

  it('同じ店のほかのアカウントで使っていても止め、名称を伏せる', async () => {
    run(`INSERT INTO events (id, name, image_url, line_account_id) VALUES ('ev-2','秘密のイベント',?,'acc-2')`, FLAT_URL);
    const res = await deleteImage();
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ data: { references: [{ kind: 'event', name: null, href: null, state: 'unavailable' }] } });
    expect(text).not.toContain('秘密のイベント');
    expect(deletedKeys).toEqual([]);
  });

  it('ほかの店の画像は 404 のまま触らない', async () => {
    imageTenant = 'tenant-B';
    const res = await deleteImage();
    expect(res.status).toBe(404);
    expect(deletedKeys).toEqual([]);
  });
});
