import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import {
  PHOTO_IMAGE_PAUSED_MESSAGE,
  PHOTO_PUBLICATION_PAUSED_MESSAGE,
  PHOTO_SUBMISSION_PAUSED_MESSAGE,
  photoPublicPipelineEnabled,
} from '../lib/photo-public-pipeline.js';
import { signPrivateImageUrl, privateImageResponseMiddleware } from '../services/image-access.js';
import { stripImageMetadata } from '../features/media/media-metadata/index.js';

const mocks = vi.hoisted(() => ({
  verifyIdentity: vi.fn(),
  getFriend: vi.fn(),
  push: vi.fn(),
  syncPhotoTags: vi.fn(),
  syncPetTags: vi.fn(),
  syncHealthTags: vi.fn(),
  canAccess: vi.fn(),
  visibleScope: vi.fn(),
}));

vi.mock('../services/liff-auth.js', () => ({ verifyCallerLineIdentity: mocks.verifyIdentity }));
vi.mock('@line-crm/db', async (original) => ({
  ...(await original<typeof import('@line-crm/db')>()),
  getFriendByLineUserIdForAccount: mocks.getFriend,
}));
vi.mock('../services/line-proxy-send.js', () => ({ pushViaHarnessProxy: mocks.push }));
vi.mock('../services/nen-tag-sync.js', () => ({
  refreshAllNenTags: vi.fn(),
  syncNenHealthTags: mocks.syncHealthTags,
  syncNenPetTags: mocks.syncPetTags,
  syncNenPhotoTags: mocks.syncPhotoTags,
}));
vi.mock('../services/account-access.js', async (original) => ({
  ...(await original<typeof import('@line-crm/db')>()),
  canAccessAllLineAccounts: mocks.canAccess,
  getVisibleLineAccountScope: mocks.visibleScope,
}));

const { nenMembers } = await import('./nen-members.js');
const { nenPhotoOperations } = await import('./nen-photo-operations.js');
const { photoSafetyRechecks } = await import('./photo-safety-rechecks.js');
const { images } = await import('./images.js');
const { fileScan, processDueFileScans } = await import('./file-scan.js');
const { get__api_friends_id_timeline_1 } = await import('./friends-timeline-handlers.js');
const { scheduled } = await import('../cron/scheduled.js');

const NOW = '2026-12-04T10:00:00.000+09:00';
const SECRET = 'synthetic-signing-secret-for-interim-stop-test';
const EC_SECRET = 'e'.repeat(40);
const PHOTO_UUID = '12345678-1234-4234-8234-123456789012';
const PNG_1X1 = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
);
const JPEG_1X1 = new Uint8Array([
  0xff, 0xd8,
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00, 0xaa,
  0xff, 0xd9,
]);

type StoreEntry = {
  body: Uint8Array;
  etag: string;
  contentType: string;
  customMetadata?: Record<string, string>;
};

let testDb: SqliteD1;
let storeMap: Map<string, StoreEntry>;
let r2Put: ReturnType<typeof vi.fn>;
let r2Get: ReturnType<typeof vi.fn>;
let r2Head: ReturnType<typeof vi.fn>;
let r2Delete: ReturnType<typeof vi.fn>;

function createStore() {
  r2Put = vi.fn(async (key: string, data: ArrayBuffer | Uint8Array, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }) => {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    storeMap.set(key, {
      body: bytes,
      etag: `etag-${key}`,
      contentType: opts?.httpMetadata?.contentType ?? 'image/png',
      customMetadata: opts?.customMetadata,
    });
  });
  r2Get = vi.fn(async (key: string) => {
    const entry = storeMap.get(key);
    if (!entry) return null;
    return {
      body: entry.body.slice(),
      etag: entry.etag,
      httpEtag: `"${entry.etag}"`,
      size: entry.body.byteLength,
      arrayBuffer: async () => entry.body.slice().buffer,
      httpMetadata: { contentType: entry.contentType },
      customMetadata: entry.customMetadata,
    };
  });
  r2Head = vi.fn(async (key: string) => {
    const entry = storeMap.get(key);
    if (!entry) return null;
    return {
      etag: entry.etag,
      size: entry.body.byteLength,
      httpMetadata: { contentType: entry.contentType },
      customMetadata: entry.customMetadata,
    };
  });
  r2Delete = vi.fn(async (key: string) => { storeMap.delete(key); });
  return { put: r2Put, get: r2Get, head: r2Head, delete: r2Delete };
}

function makeEnv(flag?: string) {
  return {
    DB: testDb.db,
    IMAGES: createStore(),
    API_KEY: SECRET,
    WORKER_PUBLIC_URL: 'https://worker.test',
    WORKER_URL: 'https://worker.test',
    NEN_EC_BASE_URL: 'https://ec.example.test',
    ECCUBE_WEBHOOK_SECRET: EC_SECRET,
    LINE_CHANNEL_ACCESS_TOKEN: 'line-token',
    FILE_SCAN_ALLOWED_PAIRS: 'scan.example.com=FILE_SCAN_SECRET_PRIMARY',
    FILE_SCAN_SECRET_PRIMARY: 'scanner-secret',
    ...(flag !== undefined ? { NEN_PHOTO_PUBLIC_PIPELINE_ENABLED: flag } : {}),
  };
}

function makeApp(flag?: string, staffRole: 'owner' | 'admin' | 'staff' = 'owner') {
  const env = makeEnv(flag);
  const app = new Hono<any>();
  app.use('*', async (c, next) => {
    c.set('staff', {
      id: 'owner-1',
      name: '管理者',
      role: staffRole,
      readOnly: false,
      tenantId: '00000000-0000-4000-8000-000000000001',
      permissionKeys: [
        'photo.submission.view',
        'photo.submission.review',
        'photo.submission.bulk_review',
        'photo.publication.manage',
        'photo.original.download',
        'photo.reward.reconcile',
      ],
    });
    c.env = env;
    await next();
  });
  app.use('/api/*', privateImageResponseMiddleware);
  app.route('/', nenPhotoOperations);
  app.route('/', photoSafetyRechecks);
  app.route('/', nenMembers);
  app.route('/', images);
  app.route('/', fileScan);
  app.get('/api/friends/:id/timeline', get__api_friends_id_timeline_1);
  return { app, env };
}

async function seedBaseData() {
  const raw = testDb.raw;
  raw.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, line_basic_id)
    VALUES ('account-a', 'channel-a', '然-NEN-', 'line-token', 'line-secret', 1, '@nen-test');
    INSERT INTO nen_ec_member_snapshots (friend_id, customer_id, purchase_count, purchase_amount, point_balance, member_rank, synced_at)
    VALUES ('friend-a', '9001', 2, 12000, 100, 'レギュラー', '${NOW}');
    INSERT INTO nen_pet_profiles (id, friend_id, name, animal_type, gender, breed, birthday, weight_kg, created_at, updated_at)
    VALUES ('pet-a', 'friend-a', 'まめ', 'dog', 'male', '柴犬', '2023-05-01', 8.0, '${NOW}', '${NOW}');
    INSERT INTO photo_reward_policies (id, version_number, policy_key, points, publication_points, summary, created_at)
    VALUES ('policy-1', 1, 'v1', 5, 200, '初期設定', '${NOW}');
  `);
  insertFriend(raw, 'friend-a', { line_account_id: 'account-a', line_user_id: 'U-friend-a', display_name: '山田太郎' });

  const hashBuf = await crypto.subtle.digest('SHA-256', PNG_1X1);
  const hashHex = Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');
  const stripped = stripImageMetadata(PNG_1X1, 'image/png');

  const publicKey = `nen-photo-public/friend-a/${PHOTO_UUID}-v1.png`;
  const reviewKey = `nen-photo-review/friend-a/${PHOTO_UUID}-v1.png`;
  const recheckPublicKey = 'nen-photo-public/friend-a/photo-recheck-pending-v1.png';
  const recheckReviewKey = 'nen-photo-review/friend-a/photo-recheck-pending-v1.png';
  const originalKey = `nen-photo-originals/friend-a/${PHOTO_UUID}.png`;
  const pendingOriginalKey = 'nen-photo-originals/friend-a/photo-pending.png';
  const unconsentedOriginalKey = 'nen-photo-originals/friend-a/photo-adopted-unconsented.png';
  const recheckOriginalKey = 'nen-photo-originals/friend-a/photo-recheck-pending.png';
  const legacyPublicKey = 'nen-photo-public/friend-a/legacy-custom.png';
  const legacyRootKey = 'legacy-custom-photo.png';
  const legacyDerivativeKey = 'media/legacy-deriv.png';

  storeMap.set(originalKey, { body: PNG_1X1, etag: 'etag-orig', contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
  storeMap.set(pendingOriginalKey, { body: PNG_1X1, etag: 'etag-orig-pending', contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
  storeMap.set(unconsentedOriginalKey, { body: PNG_1X1, etag: 'etag-orig-unconsented', contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
  storeMap.set(recheckOriginalKey, { body: PNG_1X1, etag: 'etag-orig-recheck', contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
  storeMap.set(reviewKey, { body: stripped, etag: 'etag-rev', contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
  storeMap.set(publicKey, { body: stripped, etag: 'etag-pub', contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
  storeMap.set(recheckReviewKey, { body: stripped, etag: 'etag-rev-recheck', contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
  storeMap.set(recheckPublicKey, { body: stripped, etag: 'etag-pub-recheck', contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
  storeMap.set(legacyPublicKey, { body: stripped, etag: 'etag-leg-pub', contentType: 'image/png' });
  storeMap.set(legacyRootKey, {
    body: stripped,
    etag: 'etag-leg-root',
    contentType: 'image/png',
    customMetadata: { lineAccountId: 'account-a', tenantId: '00000000-0000-4000-8000-000000000001' },
  });
  storeMap.set(legacyDerivativeKey, { body: stripped, etag: 'etag-leg-deriv', contentType: 'image/png' });
  storeMap.set('delivery.jpg', { body: JPEG_1X1, etag: 'etag-delivery', contentType: 'image/jpeg' });
  storeMap.set('nen-pet-profiles/friend-a/pet-a.jpg', {
    body: JPEG_1X1,
    etag: 'etag-pet',
    contentType: 'image/jpeg',
    customMetadata: { friendId: 'friend-a' },
  });

  // 1) 公開済み・clean・承認済み相当の写真（停止中はこれでも全部止まる必要がある）
  raw.prepare(`
    INSERT INTO nen_photo_submissions
      (id, friend_id, pet_id, line_account_id, r2_key, image_url, review_image_url, public_image_url,
       content_type, content_hash, caption, status, awarded_points, publication_consent_version,
       publication_consent_at, public_pet_name, review_version, created_at, reviewed_at, updated_at)
    VALUES (?, 'friend-a', 'pet-a', 'account-a', ?, ?, ?, ?, 'image/png', ?, '公開済みの写真', 'adopted', 5,
            'photo-public-v1', ?, 1, 2, ?, ?, ?)
  `).run(
    PHOTO_UUID,
    originalKey,
    `https://worker.test/images/${publicKey}`,
    `https://worker.test/images/${reviewKey}`,
    `https://worker.test/images/${publicKey}`,
    hashHex,
    NOW, NOW, NOW, NOW,
  );
  raw.prepare(`
    INSERT INTO media_file_scans
      (id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status, created_at, updated_at)
    VALUES ('scan-published', 'account-a', 'photo', ?, 'photo.png', 'image/png', ?, 'clean', ?, ?)
  `).run(PHOTO_UUID, PNG_1X1.byteLength, NOW, NOW);
  raw.prepare(`
    INSERT INTO nen_photo_publications
      (id, photo_id, line_account_id, status, show_owner_name, version, published_at, updated_at)
    VALUES ('pub-1', ?, 'account-a', 'published', 0, 1, ?, ?)
  `).run(PHOTO_UUID, NOW, NOW);
  raw.prepare(`
    INSERT INTO nen_photo_publication_placements
      (id, publication_id, line_account_id, placement_type, placement_label, active, created_at)
    VALUES ('place-1', 'pub-1', 'account-a', 'site', '公式サイト', 1, ?)
  `).run(NOW);

  // 2) 審査待ち・clean の写真（停止中は採用・一括採用・詳細・再確認すべて止まる）
  raw.prepare(`
    INSERT INTO nen_photo_submissions
      (id, friend_id, pet_id, line_account_id, r2_key, image_url, review_image_url, public_image_url,
       content_type, content_hash, caption, status, review_version, created_at, updated_at)
    VALUES ('photo-pending', 'friend-a', 'pet-a', 'account-a', ?, ?, ?, ?, 'image/png', ?, '審査待ち写真', 'pending', 1, ?, ?)
  `).run(
    pendingOriginalKey,
    `https://worker.test/images/${legacyPublicKey}`,
    `https://worker.test/images/${legacyPublicKey}`,
    `https://worker.test/images/${legacyPublicKey}`,
    hashHex,
    NOW, NOW,
  );
  raw.prepare(`
    INSERT INTO media_file_scans
      (id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status, created_at, updated_at)
    VALUES ('scan-pending-photo', 'account-a', 'photo', 'photo-pending', 'photo.png', 'image/png', ?, 'clean', ?, ?)
  `).run(PNG_1X1.byteLength, NOW, NOW);
  raw.prepare(`
    INSERT INTO nen_photo_risk_assessments (id, photo_id, line_account_id, flag, confidence, assessed_at, created_at)
    VALUES ('risk-1', 'photo-pending', 'account-a', 'low', 0.1, ?, ?)
  `).run(NOW, NOW);

  // 3) 採用済み・未同意・未掲載の写真（停止中は掲載同意・管理掲載とも止まる）
  raw.prepare(`
    INSERT INTO nen_photo_submissions
      (id, friend_id, pet_id, line_account_id, r2_key, image_url, review_image_url, public_image_url,
       content_type, content_hash, caption, status, review_version, created_at, reviewed_at, updated_at)
    VALUES ('photo-adopted-unconsented', 'friend-a', 'pet-a', 'account-a', ?, ?, ?, ?, 'image/png', ?, '未同意の採用写真', 'adopted', 1, ?, ?, ?)
  `).run(
    unconsentedOriginalKey,
    `https://worker.test/images/${legacyRootKey}`,
    `https://worker.test/images/${legacyRootKey}`,
    `https://worker.test/images/${legacyRootKey}`,
    hashHex,
    NOW, NOW, NOW,
  );
  raw.prepare(`
    INSERT INTO media_file_scans
      (id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status, created_at, updated_at)
    VALUES ('scan-adopted-unconsented', 'account-a', 'photo', 'photo-adopted-unconsented', 'photo.png', 'image/png', ?, 'clean', ?, ?)
  `).run(PNG_1X1.byteLength, NOW, NOW);
  raw.prepare(`
    INSERT INTO nen_photo_derivatives (id, photo_id, line_account_id, kind, source_version, r2_key, content_type, created_at)
    VALUES ('deriv-legacy', 'photo-adopted-unconsented', 'account-a', 'public', 1, ?, 'image/png', ?)
  `).run(legacyDerivativeKey, NOW);

  // 4) 安全確認再検査待ち（既存検証 D1 の2件 pending と同じ状態）
  raw.prepare(`
    INSERT INTO nen_photo_submissions
      (id, friend_id, pet_id, line_account_id, r2_key, image_url, review_image_url, public_image_url,
       content_type, content_hash, caption, status, review_version, created_at, updated_at)
    VALUES ('photo-recheck-pending', 'friend-a', 'pet-a', 'account-a', ?, ?, ?, ?, 'image/png', ?, '再確認待ち', 'pending', 1, ?, ?)
  `).run(
    recheckOriginalKey,
    `https://worker.test/images/${recheckPublicKey}`,
    `https://worker.test/images/${recheckReviewKey}`,
    `https://worker.test/images/${recheckPublicKey}`,
    hashHex,
    NOW, NOW,
  );
  raw.prepare(`
    INSERT INTO photo_safety_rechecks
      (photo_id, line_account_id, status, revision, original_key, original_etag, original_sha256,
       review_key, review_etag, public_key, public_etag, updated_at)
    VALUES ('photo-recheck-pending', 'account-a', 'ready', 2, ?, 'etag-orig-recheck', ?, ?, 'etag-rev-recheck', ?, 'etag-pub-recheck', ?)
  `).run(recheckOriginalKey, hashHex, recheckReviewKey, recheckPublicKey, NOW);
}

beforeEach(async () => {
  vi.clearAllMocks();
  testDb = createTestD1();
  storeMap = new Map();
  mocks.verifyIdentity.mockResolvedValue({ lineUserId: 'U-friend-a', lineAccountId: 'account-a' });
  mocks.getFriend.mockResolvedValue({ id: 'friend-a', is_following: 1 });
  mocks.canAccess.mockResolvedValue(true);
  mocks.visibleScope.mockResolvedValue({ allowedAccountIds: ['account-a'], ids: ['account-a'], canSeeUnassigned: false });
  mocks.push.mockResolvedValue({ ok: true });
  await seedBaseData();
});

afterEach(() => {
  testDb.raw.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('写真の公開経路を止める暫定スイッチ', () => {
  it.each([undefined, '', 'false', '0', 'no', 'yes', 'on', 'TRUE', ' true ', 'enabled', 'unexpected'])(
    '設定が %s のときは既定どおり停止側になる',
    (value) => {
      expect(photoPublicPipelineEnabled(value === undefined ? {} : { NEN_PHOTO_PUBLIC_PIPELINE_ENABLED: value })).toBe(false);
    },
  );

  it('明示的な "true" のときだけ解除される', () => {
    expect(photoPublicPipelineEnabled({ NEN_PHOTO_PUBLIC_PIPELINE_ENABLED: 'true' })).toBe(true);
  });

  it('検証設定 wrangler.staging.toml は停止側を明示し、本番 wrangler.toml は変更していない', () => {
    const stagingToml = readFileSync(new URL('../../wrangler.staging.toml', import.meta.url), 'utf8');
    const prodToml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
    expect(stagingToml).toMatch(/^NEN_PHOTO_PUBLIC_PIPELINE_ENABLED\s*=\s*"false"$/m);
    expect(prodToml).not.toContain('NEN_PHOTO_PUBLIC_PIPELINE_ENABLED');
  });
});

describe('1. 新しい写真の受付（POST /api/liff/nen/photos）', () => {
  it.each([undefined, '', 'false', 'TRUE', 'invalid'])(
    'スイッチ=%s のときは受付を503で止め、案内文を返し、R2・DB・検査・タグ同期を一切実行しない',
    async (flag) => {
      const { app } = makeApp(flag);
      const beforeSubmissions = (testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_photo_submissions').get() as { n: number }).n;
      const beforeScans = (testDb.raw.prepare('SELECT COUNT(*) AS n FROM media_file_scans').get() as { n: number }).n;

      const res = await app.request('/api/liff/nen/photos', {
        method: 'POST',
        headers: { Authorization: 'Bearer liff-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          petId: 'pet-a',
          mimeType: 'image/png',
          data: Buffer.from(PNG_1X1).toString('base64'),
          caption: '新規投稿テスト',
        }),
      });

      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toMatchObject({
        success: false,
        code: 'PHOTO_SUBMISSION_PAUSED',
        error: PHOTO_SUBMISSION_PAUSED_MESSAGE,
      });
      expect(r2Put).not.toHaveBeenCalled();
      expect(mocks.syncPhotoTags).not.toHaveBeenCalled();
      expect((testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_photo_submissions').get() as { n: number }).n).toBe(beforeSubmissions);
      expect((testDb.raw.prepare('SELECT COUNT(*) AS n FROM media_file_scans').get() as { n: number }).n).toBe(beforeScans);
    },
  );

  it('明示解除（"true"）では従来どおり201で受け付ける', async () => {
    const { app } = makeApp('true');
    const res = await app.request('/api/liff/nen/photos', {
      method: 'POST',
      headers: { Authorization: 'Bearer liff-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        petId: 'pet-a',
        mimeType: 'image/png',
        data: Buffer.from(PNG_1X1).toString('base64'),
        caption: '解除後の投稿',
      }),
    });
    expect(res.status).toBe(201);
    expect(r2Put).toHaveBeenCalledTimes(2);
    expect(mocks.syncPhotoTags).toHaveBeenCalledTimes(1);
  });
});

describe('2. 自動処理（検査Cron・報酬Cron・再評価/派生ジョブ・ファイル検査の戻し）', () => {
  it('processDueFileScans は停止中に photo を処理せず pending のまま残し、写真以外の素材だけ処理する', async () => {
    const broadcastKey = 'broadcast-media/account-a/banner.png';
    storeMap.set(broadcastKey, { body: PNG_1X1, etag: 'etag-bc', contentType: 'image/png' });
    testDb.raw.prepare(`
      INSERT INTO media_file_scans
        (id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status, next_retry_at, created_at, updated_at)
      VALUES
        ('scan-photo-cron', 'account-a', 'photo', 'photo-recheck-pending', 'photo.png', 'image/png', ?, 'pending', '2026-01-01T00:00:00.000Z', ?, ?),
        ('scan-broadcast-cron', 'account-a', 'broadcast_asset', ?, 'banner.png', 'image/png', ?, 'pending', '2026-01-01T00:00:00.000Z', ?, ?)
    `).run(PNG_1X1.byteLength, NOW, NOW, broadcastKey, PNG_1X1.byteLength, NOW, NOW);

    const pausedEnv = makeEnv(undefined);
    const pausedResult = await processDueFileScans(pausedEnv as any, 20);
    expect(pausedResult).toEqual({ processed: 1, stillPending: 0 });
    expect(testDb.raw.prepare("SELECT status, attempts FROM media_file_scans WHERE id='scan-photo-cron'").get()).toEqual({ status: 'pending', attempts: 0 });
    expect(testDb.raw.prepare("SELECT status FROM media_file_scans WHERE id='scan-broadcast-cron'").get()).toEqual({ status: 'clean' });

    const unlockedEnv = makeEnv('true');
    const unlockedResult = await processDueFileScans(unlockedEnv as any, 20);
    expect(unlockedResult).toEqual({ processed: 1, stillPending: 0 });
    expect(testDb.raw.prepare("SELECT status FROM media_file_scans WHERE id='scan-photo-cron'").get()).toEqual({ status: 'clean' });
  });

  it('停止中に上限（20件）以上の photo pending が先頭を占めても、後ろの写真以外のジョブが繰り返し実行で処理され、解除すると写真も処理される', async () => {
    const photoCount = 25;
    const nonPhotoCount = 22;

    for (let i = 0; i < photoCount; i += 1) {
      const seq = String(i + 1).padStart(2, '0');
      const photoId = `photo-overflow-${seq}`;
      const origKey = `nen-photo-originals/friend-a/${photoId}.png`;
      const pubKey = `nen-photo-public/friend-a/${photoId}.png`;
      const revKey = `nen-photo-review/friend-a/${photoId}.png`;
      const ts = `2026-01-01T00:00:${seq}.000Z`;
      storeMap.set(origKey, { body: PNG_1X1, etag: `etag-${photoId}`, contentType: 'image/png', customMetadata: { friendId: 'friend-a' } });
      testDb.raw.prepare(`
        INSERT INTO nen_photo_submissions
          (id, friend_id, pet_id, line_account_id, r2_key, image_url, review_image_url, public_image_url,
           content_type, content_hash, caption, status, review_version, created_at, updated_at)
        VALUES (?, 'friend-a', 'pet-a', 'account-a', ?, ?, ?, ?, 'image/png', 'hash-overflow', '滞留写真', 'pending', 1, ?, ?)
      `).run(
        photoId,
        origKey,
        `https://worker.test/images/${pubKey}`,
        `https://worker.test/images/${revKey}`,
        `https://worker.test/images/${pubKey}`,
        ts,
        ts,
      );
      testDb.raw.prepare(`
        INSERT INTO media_file_scans
          (id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status, next_retry_at, created_at, updated_at)
        VALUES (?, 'account-a', 'photo', ?, ?, 'image/png', ?, 'pending', ?, ?, ?)
      `).run(`scan-photo-overflow-${seq}`, photoId, `${photoId}.png`, PNG_1X1.byteLength, ts, ts, ts);
    }

    for (let i = 0; i < nonPhotoCount; i += 1) {
      const seq = String(i + 1).padStart(2, '0');
      const isFormDoc = i % 2 === 1;
      const kind = isFormDoc ? 'form_file' : 'broadcast_asset';
      const r2Key = isFormDoc
        ? `private/form-documents/account-a/doc-${seq}.png`
        : `broadcast-media/account-a/banner-${seq}.png`;
      const ts = `2026-01-01T00:01:${seq}.000Z`;
      storeMap.set(r2Key, { body: PNG_1X1, etag: `etag-non-photo-${seq}`, contentType: 'image/png' });
      testDb.raw.prepare(`
        INSERT INTO media_file_scans
          (id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status, next_retry_at, created_at, updated_at)
        VALUES (?, 'account-a', ?, ?, ?, 'image/png', ?, 'pending', ?, ?, ?)
      `).run(`scan-non-photo-overflow-${seq}`, kind, r2Key, `item-${seq}.png`, PNG_1X1.byteLength, ts, ts, ts);
    }

    const pausedEnv = makeEnv('false');
    // 上限20件で繰り返し実行しても、先頭25件の photo に塞がれず写真以外22件がすべて進む
    const run1 = await processDueFileScans(pausedEnv as any, 20);
    expect(run1).toEqual({ processed: 20, stillPending: 0 });
    const run2 = await processDueFileScans(pausedEnv as any, 20);
    expect(run2).toEqual({ processed: 2, stillPending: 0 });
    const run3 = await processDueFileScans(pausedEnv as any, 20);
    expect(run3).toEqual({ processed: 0, stillPending: 0 });

    const nonPhotoCounts = testDb.raw.prepare(`
      SELECT status, COUNT(*) AS n
        FROM media_file_scans
       WHERE id LIKE 'scan-non-photo-overflow-%'
       GROUP BY status
    `).all();
    expect(nonPhotoCounts).toEqual([{ status: 'clean', n: nonPhotoCount }]);

    const pausedPhotoCounts = testDb.raw.prepare(`
      SELECT status, COUNT(*) AS n, MAX(attempts) AS max_attempts
        FROM media_file_scans
       WHERE id LIKE 'scan-photo-overflow-%'
       GROUP BY status
    `).all();
    expect(pausedPhotoCounts).toEqual([{ status: 'pending', n: photoCount, max_attempts: 0 }]);

    // スイッチを解除すると、pending のまま残っていた写真25件も繰り返し実行で処理される
    const unlockedEnv = makeEnv('true');
    const unlockRun1 = await processDueFileScans(unlockedEnv as any, 20);
    expect(unlockRun1).toEqual({ processed: 20, stillPending: 0 });
    const unlockRun2 = await processDueFileScans(unlockedEnv as any, 20);
    expect(unlockRun2).toEqual({ processed: 5, stillPending: 0 });

    const unlockedPhotoCounts = testDb.raw.prepare(`
      SELECT status, COUNT(*) AS n
        FROM media_file_scans
       WHERE id LIKE 'scan-photo-overflow-%'
       GROUP BY status
    `).all();
    expect(unlockedPhotoCounts).toEqual([{ status: 'clean', n: photoCount }]);
  });

  it('ファイル検査の retry / release は停止中に photo だけ止め、media は止めない', async () => {
    testDb.raw.prepare(`
      INSERT INTO media_file_scans
        (id, line_account_id, subject_kind, subject_id, filename, mime_type, size_bytes, status, created_at, updated_at)
      VALUES
        ('scan-q-photo', 'account-a', 'photo', 'photo-pending', 'photo.png', 'image/png', 100, 'quarantined', ?, ?),
        ('scan-q-media', 'account-a', 'media', 'media-1', 'a.png', 'image/png', 100, 'quarantined', ?, ?)
    `).run(NOW, NOW, NOW, NOW);

    const { app } = makeApp('false');
    const retryPhoto = await app.request('/api/file-scans/scan-q-photo/retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'account-a' }),
    });
    expect(retryPhoto.status).toBe(503);
    const releasePhoto = await app.request('/api/file-scans/scan-q-photo/release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'account-a', reason: '確認済み' }),
    });
    expect(releasePhoto.status).toBe(503);
    expect(testDb.raw.prepare("SELECT status FROM media_file_scans WHERE id='scan-q-photo'").get()).toEqual({ status: 'quarantined' });

    const releaseMedia = await app.request('/api/file-scans/scan-q-media/release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'account-a', reason: '確認済み' }),
    });
    expect(releaseMedia.status).toBe(200);
    expect(testDb.raw.prepare("SELECT status FROM media_file_scans WHERE id='scan-q-media'").get()).toEqual({ status: 'clean' });
  });

  it('再評価・派生画像生成のキュー受付を停止中は503で止め、解除時は202で受け付ける', async () => {
    const paused = makeApp(undefined).app;
    const reqInit = (body: object, key: string) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });

    expect((await paused.request('/api/nen-members/photos/photo-pending/assessments/re-evaluate', reqInit({ lineAccountId: 'account-a', expectedVersion: 1 }, 'assess-key-1'))).status).toBe(503);
    expect((await paused.request('/api/nen-members/photos/photo-pending/assets/process', reqInit({ lineAccountId: 'account-a', expectedVersion: 1, operation: 'public' }, 'asset-key-1'))).status).toBe(503);
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_photo_assessment_runs').get()).toEqual({ n: 0 });
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_photo_asset_jobs').get()).toEqual({ n: 0 });

    const unlocked = makeApp('true').app;
    expect((await unlocked.request('/api/nen-members/photos/photo-pending/assessments/re-evaluate', reqInit({ lineAccountId: 'account-a', expectedVersion: 1 }, 'assess-key-2'))).status).toBe(202);
    expect((await unlocked.request('/api/nen-members/photos/photo-pending/assets/process', reqInit({ lineAccountId: 'account-a', expectedVersion: 1, operation: 'public' }, 'asset-key-2'))).status).toBe(202);
  });

  it('delivery Cron は停止中に採用報酬・掲載報酬の自動送信を行わず、解除時だけ送信する', async () => {
    testDb.raw.prepare(`
      INSERT INTO nen_photo_reward_outbox
        (id, photo_id, line_account_id, friend_id, customer_id, provider_award_key, policy_version, points, status, next_attempt_at, created_at, updated_at)
      VALUES ('rew-1', ?, 'account-a', 'friend-a', '9001', 'nen-photo:1', 'v1', 5, 'pending', '2026-01-01T00:00:00.000+09:00', ?, ?)
    `).run(PHOTO_UUID, NOW, NOW);
    // pub-1 作成時のトリガーで積まれた掲載報酬 outbox の次回試行時刻を過去にして即時対象にする。
    testDb.raw.prepare(`
      UPDATE nen_photo_publication_reward_outbox
         SET status = 'pending', next_attempt_at = '2026-01-01T00:00:00.000+09:00'
       WHERE photo_id = ?
    `).run(PHOTO_UUID);
    expect(testDb.raw.prepare('SELECT status FROM nen_photo_publication_reward_outbox WHERE photo_id = ?').get(PHOTO_UUID)).toEqual({ status: 'pending' });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/line-harness/photo-points')) {
        return new Response(JSON.stringify({ success: true, pointBalance: 305 }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;
    const event = { cron: '*/5 * * * *', scheduledTime: Date.parse('2026-12-04T10:00:00Z') } as ScheduledEvent;

    await scheduled(event, makeEnv(undefined) as any, ctx);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/line-harness/photo-points'))).toBe(false);
    expect(testDb.raw.prepare("SELECT status FROM nen_photo_reward_outbox WHERE id='rew-1'").get()).toEqual({ status: 'pending' });
    expect(testDb.raw.prepare('SELECT status FROM nen_photo_publication_reward_outbox WHERE photo_id = ?').get(PHOTO_UUID)).toEqual({ status: 'pending' });

    await scheduled(event, makeEnv('true') as any, ctx);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/line-harness/photo-points'))).toHaveLength(2);
    expect(testDb.raw.prepare("SELECT status FROM nen_photo_reward_outbox WHERE id='rew-1'").get()).toEqual({ status: 'synced' });
    expect(testDb.raw.prepare('SELECT status FROM nen_photo_publication_reward_outbox WHERE photo_id = ?').get(PHOTO_UUID)).toEqual({ status: 'synced' });
  });
});

describe('3. 画像の直接取得（/images/*・review・古いカスタムURL・プレビュー・原本ダウンロード）', () => {
  it('停止中は public・署名付き review・originals・古いカスタムURL・派生・/api/images・安全確認プレビュー・原本取得のすべてで画像本体を返さない', async () => {
    const { app } = makeApp(undefined);
    const publicPath = `/images/nen-photo-public/friend-a/${PHOTO_UUID}-v1.png`;
    const reviewSigned = await signPrivateImageUrl(
      new URL(`https://worker.test/images/nen-photo-review/friend-a/${PHOTO_UUID}-v1.png`),
      SECRET,
    );

    for (const target of [
      publicPath,
      reviewSigned,
      '/images/nen-photo-public/friend-a/legacy-custom.png',
      '/images/legacy-custom-photo.png',
      '/images/media/legacy-deriv.png',
      '/api/images/legacy-custom-photo.png?account_id=account-a',
      '/api/nen-members/photos/photo-recheck-pending/safety/preview?accountId=account-a&revision=2',
    ]) {
      r2Get.mockClear();
      const res = await app.request(target);
      expect(res.status, target).toBe(409);
      expect(res.headers.get('Content-Type')).toContain('application/json');
      await expect(res.json()).resolves.toMatchObject({
        success: false,
        code: 'PHOTO_DELIVERY_PAUSED',
        error: PHOTO_IMAGE_PAUSED_MESSAGE,
      });
      expect(r2Get, `R2 read on ${target}`).not.toHaveBeenCalled();
    }

    r2Get.mockClear();
    const origRes = await app.request(`/images/nen-photo-originals/friend-a/${PHOTO_UUID}.png`);
    expect(origRes.status).toBe(404);
    expect(r2Get).not.toHaveBeenCalled();

    const issueDownload = await app.request(`/api/nen-members/photos/${PHOTO_UUID}/original-download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'dl-key-1234', 'X-Step-Up-Token': 'step-up' },
      body: JSON.stringify({ lineAccountId: 'account-a', expectedVersion: 2 }),
    });
    expect(issueDownload.status).toBe(503);

    const consumeDownload = await app.request('/api/nen-members/photos/original-download/some-token?accountId=account-a');
    expect(consumeDownload.status).toBe(409);
    expect(r2Get).not.toHaveBeenCalled();
  });

  it('停止中でも写真以外の画像（配信画像・ペットプロフィール画像）は取得できる', async () => {
    const { app } = makeApp(undefined);
    const delivery = await app.request('/images/delivery.jpg');
    expect(delivery.status).toBe(200);

    const signedPet = await signPrivateImageUrl(
      new URL('https://worker.test/images/nen-pet-profiles/friend-a/pet-a.jpg'),
      SECRET,
    );
    const petImage = await app.request(signedPet);
    expect(petImage.status).toBe(200);
  });

  it('明示解除（"true"）では公開画像と署名付き review 画像が200で返る', async () => {
    const { app } = makeApp('true');
    const pub = await app.request(`/images/nen-photo-public/friend-a/${PHOTO_UUID}-v1.png`);
    expect(pub.status).toBe(200);

    const reviewSigned = await signPrivateImageUrl(
      new URL(`https://worker.test/images/nen-photo-review/friend-a/${PHOTO_UUID}-v1.png`),
      SECRET,
    );
    const rev = await app.request(reviewSigned);
    expect(rev.status).toBe(200);
  });
});

describe('4. 採用・掲載・公開一覧・公式サイト・LIFF会員画面・LIFF掲載同意・安全確認', () => {
  it('停止中は審査/採用・一括審査・掲載・並び順変更・掲載先変更・回転・報酬再試行・通知再送・安全確認再検査/決定をすべて503で止める', async () => {
    const { app } = makeApp(undefined);
    const json = (method: string, body: object, key = 'idem-key-12345') => ({
      method,
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });

    expect((await app.request('/api/nen-members/photos/photo-pending/review', json('PUT', { accountId: 'account-a', status: 'adopted', expectedVersion: 1 }))).status).toBe(503);
    expect((await app.request('/api/nen-members/photos/photo-pending/review', json('PUT', { accountId: 'account-a', status: 'rejected', reasonCode: 'quality', expectedVersion: 1 }))).status).toBe(503);
    expect((await app.request('/api/nen-members/photos/decisions/bulk', json('POST', { lineAccountId: 'account-a', decisions: [{ photoId: 'photo-pending', decision: 'approve', expectedVersion: 1 }] }))).status).toBe(503);
    expect((await app.request('/api/nen-members/photos/photo-adopted-unconsented/publish', json('POST', { accountId: 'account-a', expectedVersion: 0 }))).status).toBe(503);
    expect((await app.request('/api/nen-members/photos/publications/order', json('PUT', { accountId: 'account-a', items: [{ id: 'pub-1', expectedVersion: 1 }] }))).status).toBe(503);
    expect((await app.request('/api/nen-members/photos/publications/pub-1/placements', json('PUT', { accountId: 'account-a', expectedVersion: 1, placements: [{ type: 'site', label: '公式サイト' }] }))).status).toBe(503);
    expect((await app.request('/api/nen-members/photos/photo-pending/rotation', json('PUT', { accountId: 'account-a', rotation: 90, expectedVersion: 1 }))).status).toBe(503);
    expect((await app.request(`/api/nen-members/photos/${PHOTO_UUID}/point-retry`, json('POST', { accountId: 'account-a' }))).status).toBe(503);
    expect((await app.request(`/api/nen-members/photos/${PHOTO_UUID}/point-reconcile`, json('POST', { accountId: 'account-a' }))).status).toBe(503);
    expect((await app.request(`/api/nen-members/photos/${PHOTO_UUID}/notification/retry`, json('POST', { accountId: 'account-a' }))).status).toBe(503);
    expect((await app.request('/api/nen-members/photos/photo-recheck-pending/safety/recheck', json('POST', { accountId: 'account-a', revision: 2 }))).status).toBe(503);
    expect((await app.request('/api/nen-members/photos/photo-recheck-pending/safety/decision', json('POST', { accountId: 'account-a', revision: 2, decision: 'approved' }))).status).toBe(503);

    expect(testDb.raw.prepare("SELECT status FROM nen_photo_submissions WHERE id='photo-pending'").get()).toEqual({ status: 'pending' });
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM nen_photo_reward_outbox').get()).toEqual({ n: 0 });
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('停止中は公開一覧・順序一覧・公式サイト一覧が空になり、写真詳細と派生一覧は409、会員/友だち/タイムライン応答は画像URLをnullにする', async () => {
    const { app } = makeApp(undefined);

    const pubs = await app.request('/api/nen-members/photos/publications?accountId=account-a');
    expect(pubs.status).toBe(200);
    await expect(pubs.json()).resolves.toMatchObject({
      success: true,
      data: { summary: { publishedCount: 0 }, items: [], pendingWithdrawals: [], withdrawnItems: [] },
    });

    const pubOrder = await app.request('/api/nen-members/photos/publications/order?accountId=account-a');
    expect(pubOrder.status).toBe(200);
    await expect(pubOrder.json()).resolves.toEqual({ success: true, data: { items: [] } });

    const adopted = await app.request('/api/public/nen/adopted-photos?lineAccountId=account-a', {
      headers: { Origin: 'https://stg.nen-petfood.com' },
    });
    expect(adopted.status).toBe(200);
    expect(adopted.headers.get('Cache-Control')).toBe('no-store');
    expect(adopted.headers.get('Access-Control-Allow-Origin')).toBe('https://stg.nen-petfood.com');
    await expect(adopted.json()).resolves.toEqual({ success: true, data: [] });

    expect((await app.request(`/api/nen-members/photos/${PHOTO_UUID}?accountId=account-a`)).status).toBe(409);
    expect((await app.request(`/api/nen-members/photos/${PHOTO_UUID}/assets/derivatives?accountId=account-a`)).status).toBe(409);

    const liffMember = await app.request('/api/liff/nen/member', {
      headers: { Authorization: 'Bearer liff-token' },
    });
    expect(liffMember.status).toBe(200);
    const liffJson = await liffMember.json() as {
      data: {
        owner: { displayName: string };
        pets: unknown[];
        photos: Array<{ id: string; imageUrl: string | null; sitePublished: boolean }>;
        photoSubmissionPaused: boolean;
        photoSubmissionPauseMessage: string | null;
      };
    };
    expect(liffJson.data.owner.displayName).toBe('山田太郎');
    expect(liffJson.data.pets).toHaveLength(1);
    expect(liffJson.data.photoSubmissionPaused).toBe(true);
    expect(liffJson.data.photoSubmissionPauseMessage).toBe(PHOTO_SUBMISSION_PAUSED_MESSAGE);
    expect(liffJson.data.photos.length).toBeGreaterThan(0);
    for (const p of liffJson.data.photos) {
      expect(p.imageUrl).toBeNull();
      expect(p.sitePublished).toBe(false);
    }

    const friendDetail = await app.request('/api/nen-members/friends/friend-a');
    expect(friendDetail.status).toBe(200);
    const friendJson = await friendDetail.json() as { data: { pets: unknown[]; photos: Array<{ review_image_url: string | null; public_image_url: string | null }> } };
    expect(friendJson.data.pets).toHaveLength(1);
    for (const p of friendJson.data.photos) {
      expect(p.review_image_url).toBeNull();
      expect(p.public_image_url).toBeNull();
    }

    const timeline = await app.request('/api/friends/friend-a/timeline');
    expect(timeline.status).toBe(200);
    const timelineJson = await timeline.json() as { data: { items: Array<{ source: { kind: string; url: string | null } }> } };
    const photoEvents = timelineJson.data.items.filter((i) => i.source.kind === 'nen_photo_submission');
    expect(photoEvents.length).toBeGreaterThan(0);
    for (const ev of photoEvents) expect(ev.source.url).toBeNull();
  });

  it('LIFF 掲載同意（consent=true）は停止中に503で止め、同意取り下げ（consent=false）は安全側として受け付ける', async () => {
    const { app } = makeApp(undefined);
    const grant = await app.request('/api/liff/nen/photos/photo-adopted-unconsented/publication-consent', {
      method: 'PUT',
      headers: { Authorization: 'Bearer liff-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ consent: true, consentVersion: 'photo-public-v1', showPetName: true }),
    });
    expect(grant.status).toBe(503);
    await expect(grant.json()).resolves.toMatchObject({
      success: false,
      code: 'PHOTO_PUBLICATION_PAUSED',
      error: PHOTO_PUBLICATION_PAUSED_MESSAGE,
    });
    expect(testDb.raw.prepare("SELECT publication_consent_at FROM nen_photo_submissions WHERE id='photo-adopted-unconsented'").get()).toEqual({ publication_consent_at: null });

    const withdrawConsent = await app.request(`/api/liff/nen/photos/${PHOTO_UUID}/publication-consent`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer liff-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ consent: false }),
    });
    expect(withdrawConsent.status).toBe(200);
  });

  it('明示解除（"true"）では公式サイト・公開一覧・LIFF会員画面のimageUrl・LIFF同意・採用が通常動作へ戻る', async () => {
    const { app } = makeApp('true');

    const adopted = await app.request('/api/public/nen/adopted-photos?lineAccountId=account-a');
    expect(adopted.status).toBe(200);
    expect(((await adopted.json()) as { data: unknown[] }).data).toHaveLength(1);

    const pubs = await app.request('/api/nen-members/photos/publications?accountId=account-a');
    expect(pubs.status).toBe(200);
    expect(((await pubs.json()) as { data: { items: unknown[] } }).data.items).toHaveLength(1);

    const liffMember = await app.request('/api/liff/nen/member', {
      headers: { Authorization: 'Bearer liff-token' },
    });
    const liffJson = await liffMember.json() as {
      data: { photoSubmissionPaused: boolean; photos: Array<{ id: string; imageUrl: string | null; sitePublished: boolean }> };
    };
    expect(liffJson.data.photoSubmissionPaused).toBe(false);
    const publishedEntry = liffJson.data.photos.find((p) => p.id === PHOTO_UUID);
    expect(publishedEntry?.imageUrl).toContain(`/images/nen-photo-public/friend-a/${PHOTO_UUID}-v1.png`);
    expect(publishedEntry?.sitePublished).toBe(true);

    const consent = await app.request('/api/liff/nen/photos/photo-adopted-unconsented/publication-consent', {
      method: 'PUT',
      headers: { Authorization: 'Bearer liff-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ consent: true, consentVersion: 'photo-public-v1', showPetName: false }),
    });
    expect(consent.status).toBe(200);

    const review = await app.request('/api/nen-members/photos/photo-pending/review', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'review-unlocked-key' },
      body: JSON.stringify({ accountId: 'account-a', status: 'adopted', expectedVersion: 1 }),
    });
    expect(review.status).toBe(200);
  });
});

describe('5. 止めないもの（管理一覧の件数/状態表示・掲載撤回・会員/ペット/健康機能）', () => {
  it('管理画面の写真一覧（画像URLなし）・集計・安全確認一覧/履歴・概要・掲載撤回は停止中でも使える', async () => {
    const { app } = makeApp(undefined);

    const list = await app.request('/api/nen-members/photos?accountId=account-a');
    expect(list.status).toBe(200);
    const listJson = await list.json() as { data: Array<{ id: string; status: string; image_url: string | null }> };
    expect(listJson.data.length).toBeGreaterThan(0);
    for (const row of listJson.data) expect(row.image_url).toBeNull();

    expect((await app.request('/api/nen-members/photos/review-metrics?accountId=account-a')).status).toBe(200);
    expect((await app.request('/api/nen-members/photos/safety?accountId=account-a')).status).toBe(200);

    const history = await app.request('/api/nen-members/photos/photo-recheck-pending/safety/history?accountId=account-a');
    expect(history.status).toBe(200);
    await expect(history.json()).resolves.toMatchObject({
      success: true,
      data: { status: 'ready', previewAvailable: false },
    });

    expect((await app.request('/api/nen-members/overview')).status).toBe(200);

    const withdraw = await app.request('/api/nen-members/photos/publications/pub-1/withdraw', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'withdraw-key-123' },
      body: JSON.stringify({ accountId: 'account-a', expectedVersion: 1 }),
    });
    expect(withdraw.status).toBe(200);
  });

  it('ペット登録・編集・ペットアイコン・健康日記・要ケア・ランク一覧は停止中でも正常に動く', async () => {
    const { app } = makeApp(undefined);
    const liffHeaders = { Authorization: 'Bearer liff-token', 'Content-Type': 'application/json' };

    const updatePet = await app.request('/api/liff/nen/pets/pet-a', {
      method: 'PUT',
      headers: liffHeaders,
      body: JSON.stringify({ weightKg: 8.5 }),
    });
    expect(updatePet.status).toBe(200);

    const petPhoto = await app.request('/api/liff/nen/pets/pet-a/photo', {
      method: 'POST',
      headers: liffHeaders,
      body: JSON.stringify({ data: `data:image/jpeg;base64,${Buffer.from(JPEG_1X1).toString('base64')}` }),
    });
    expect(petPhoto.status).toBe(200);

    const healthPost = await app.request('/api/liff/nen/health-logs', {
      method: 'POST',
      headers: liffHeaders,
      body: JSON.stringify({ petId: 'pet-a', stoolStatus: 'normal', appetite: 'good', weightKg: 8.5 }),
    });
    expect(healthPost.status).toBe(201);

    expect((await app.request('/api/liff/nen/health-logs', { headers: { Authorization: 'Bearer liff-token' } })).status).toBe(200);
    expect((await app.request('/api/nen-members/care-flags')).status).toBe(200);
    expect((await app.request('/api/nen-members/ranks')).status).toBe(200);
  });
});
