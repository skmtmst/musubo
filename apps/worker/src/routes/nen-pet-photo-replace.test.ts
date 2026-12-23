import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';

const liffAuth = vi.hoisted(() => ({
  verifyCallerLineIdentity: vi.fn(),
  verifyCallerLineUserId: vi.fn(),
}));
vi.mock('../services/liff-auth.js', () => liffAuth);
vi.mock('../services/line-proxy-send.js', () => ({ pushViaHarnessProxy: vi.fn() }));

const { nenMembers } = await import('./nen-members.js');

/*
 * お客さまがペットの写真を替えた時に、前の写真だけを消す。
 * 自分のペットの写真の置き場の外のキー・ほかの行と共有するキー・
 * 更新に負けた時・ペットが外された時は、前のキーに触れない。
 */
let sql: Database.Database;
let db: D1Database;
let deleted: string[];
let put: string[];
let onPut: (() => void) | null;
let pending: Promise<unknown>[];

const JPEG = `data:image/jpeg;base64,${btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xd9))}`;
const OWN_OLD = 'nen-pet-profiles/friend-a/pet-a-old.jpg';

beforeEach(() => {
  const created = createTestD1();
  sql = created.raw;
  db = created.db;
  deleted = [];
  put = [];
  onPut = null;
  pending = [];
  sql.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
    VALUES ('account-nen', 'channel-nen', '然', 'token', 'secret');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following, created_at, updated_at) VALUES
      ('friend-a', 'U-a', '見本 141', 'account-nen', 1, '2026-09-01', '2026-09-01');
    INSERT INTO nen_pet_profiles (id, friend_id, name, animal_type, concerns, created_at, updated_at) VALUES
      ('pet-a', 'friend-a', 'モモ', 'dog', '[]', '2026-09-01', '2026-09-01'),
      ('pet-b', 'friend-a', 'ハナ', 'cat', '[]', '2026-09-01', '2026-09-01');
  `);
});

function upload(petId = 'pet-a') {
  liffAuth.verifyCallerLineIdentity.mockResolvedValue({ lineUserId: 'U-a', lineAccountId: 'account-nen' });
  const harness = new Hono<any>();
  harness.use('*', async (c, next) => {
    c.env = {
      DB: db,
      IMAGES: {
        put: async (key: string) => { put.push(key); if (onPut) { const hook = onPut; onPut = null; hook(); } },
        delete: async (key: string) => { deleted.push(key); },
      },
    };
    await next();
  });
  harness.route('/', nenMembers);
  return harness.request(`/api/liff/nen/pets/${petId}/photo`, {
    method: 'POST',
    headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: JPEG }),
  }, undefined, { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); }, passThroughOnException() {} } as unknown as ExecutionContext);
}

async function settle() {
  await Promise.all(pending);
}

const petKey = (id: string) => (sql.prepare('SELECT image_r2_key FROM nen_pet_profiles WHERE id = ?').get(id) as { image_r2_key: string | null }).image_r2_key;

describe('ペットの写真の差し替え', () => {
  it('自分のペットの前の写真は消す（対照）', async () => {
    sql.prepare('UPDATE nen_pet_profiles SET image_r2_key = ? WHERE id = ?').run(OWN_OLD, 'pet-a');
    const res = await upload();
    await settle();
    expect(res.status).toBe(200);
    expect(petKey('pet-a')).toBe(put[0]);
    expect(deleted).toEqual([OWN_OLD]);
  });

  it('自分のペットの写真の置き場の外のキーは消さない', async () => {
    sql.prepare('UPDATE nen_pet_profiles SET image_r2_key = ? WHERE id = ?').run('media/account-nen/store-logo.png', 'pet-a');
    expect((await upload()).status).toBe(200);
    await settle();
    expect(deleted).toEqual([]);
  });

  it('ほかのペットと共有しているキーは消さない', async () => {
    sql.prepare('UPDATE nen_pet_profiles SET image_r2_key = ?').run(OWN_OLD);
    expect((await upload()).status).toBe(200);
    await settle();
    expect(deleted).toEqual([]);
    expect(petKey('pet-b')).toBe(OWN_OLD);
  });

  it('上げている間にほかの差し替えが先に保存されたら、勝った方の写真もその前の写真も消さない', async () => {
    sql.prepare('UPDATE nen_pet_profiles SET image_r2_key = ? WHERE id = ?').run(OWN_OLD, 'pet-a');
    const winner = 'nen-pet-profiles/friend-a/pet-a-winner.jpg';
    onPut = () => sql.prepare('UPDATE nen_pet_profiles SET image_r2_key = ? WHERE id = ?').run(winner, 'pet-a');
    const res = await upload();
    await settle();
    expect(res.status).toBe(409);
    expect(petKey('pet-a')).toBe(winner);
    expect(deleted).not.toContain(OWN_OLD);
    expect(deleted).not.toContain(winner);
    // 負けた方が上げた実体は誰も指さないので片付ける。
    expect(deleted).toEqual([put[0]]);
  });

  it('上げている間にペットが外されたら、写真の列も前の写真も触らない', async () => {
    sql.prepare('UPDATE nen_pet_profiles SET image_r2_key = ? WHERE id = ?').run(OWN_OLD, 'pet-a');
    onPut = () => sql.prepare("UPDATE nen_pet_profiles SET archived_at = '2026-12-01' WHERE id = 'pet-a'").run();
    const res = await upload();
    await settle();
    expect(res.status).toBe(409);
    expect(petKey('pet-a')).toBe(OWN_OLD);
    expect(deleted).toEqual([put[0]]);
  });
});
