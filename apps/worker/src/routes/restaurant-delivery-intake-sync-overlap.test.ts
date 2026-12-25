/**
 * 受付の自動の再開のうち、同じ接続を使う別の店・前の版の Worker が書いた行（版なし）の決まり。
 * 接続は環境×サービスで1つで、要求に店の識別子が無い。重なりは書き込まず、読む時に両方の店で同じように計算する。
 */
import { describe, expect, it } from 'vitest';
import { intakeViews, sendManualIntake, syncIntake } from '../services/restaurant-delivery-intake-sync.js';
import {
  ackSeen, addStoreWithTenant, aroundClaim, at, env, EXPIRES, insertOp, list, NOW_SEC, remote, resume, seedState, seedStop, sent, state, sweep, testDb,
  installIntakeHarness,
} from './restaurant-delivery-intake-sync.harness.js';

installIntakeHarness();

const SHIBUYA = { id: 'store-shibuya', lineAccountId: 'account-2' };
const STORE_B = { id: 'store-b', lineAccountId: 'account-b' };
const viewOf = async (storeId: string, time = Math.floor(Date.now() / 1000)) => (await intakeViews(env, storeId, ['demaecan'], time)).get('demaecan')!;

describe('店を区別できない接続（環境×サービスで1つ）', () => {
  it('止めた統括・保管したアカウントの店でも、同じサービスを使ったことがあれば自動では送らず要確認（理由だけ返す）。手で押した再開は送る', async () => {
    seedStop({ until: EXPIRES });
    addStoreWithTenant('store-z', 'account-z', false);
    testDb.raw.prepare(`UPDATE tenants SET status = 'suspended' WHERE id = 'tenant-store-z'`).run();
    testDb.raw.prepare(`UPDATE line_accounts SET archived_at = ?, is_active = 0 WHERE id = 'account-z'`).run(NOW_SEC);
    insertOp({ id: 'z-old', store: 'store-z', account: 'account-z', action: 'intake_stop', status: 'failed', reach: 'rejected', target: 1, until: NOW_SEC + 60, startedMs: 1, completedMs: 2, createdAt: NOW_SEC - 86_400 * 30 });
    at(EXPIRES);
    expect(await sweep()).toMatchObject({ attempted: 0 });
    expect(sent).toHaveLength(0);
    const listed = (await list()).demaecan!;
    expect(listed).toMatchObject({ sync: 'needs_check', checkReason: 'auto_blocked' });
    expect(listed.checkMessage).toContain('確かめてください');
    expect(listed.checkMessage).not.toContain('［再開］');
    expect(JSON.stringify(listed)).not.toMatch(/store-z|account-z|別の/);
    const since = state('demaecan')?.needs_check_since;
    expect(since).not.toBeNull();
    at(EXPIRES + 600);
    await sweep();
    expect(state('demaecan')?.needs_check_since).toBe(since);
    const pressed = await ackSeen('demaecan');
    expect(pressed.status).toBe(409);
    expect(await pressed.json()).toMatchObject({ code: 'INTAKE_AUTO_BLOCKED' });
    expect((await resume(['demaecan'])).status).toBe(200);
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('もう一店の停止の期限が来ても、手で止めた別の店の受付を開かない', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedStop({ until: NOW_SEC + 3600 });
    seedStop({ store: 'store-b', account: 'account-b', until: NOW_SEC + 30 });
    at(NOW_SEC + 60);
    await sweep();
    expect(sent).toHaveLength(0);
    expect(await viewOf('store-b')).toMatchObject({ sync: 'needs_check', checkReason: 'auto_blocked' });
  });

  it('読んだ後・権利を取る前に2店目がつながったら、自動では送らない', async () => {
    seedStop({ until: EXPIRES });
    addStoreWithTenant('store-b', 'account-b', true);
    at(EXPIRES);
    const restore = aroundClaim({ before: async () => { seedState({ store: 'store-b', account: 'account-b', status: 'open', version: 1 }); } });
    try {
      expect((await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES)).attempts).toBe(0);
    } finally { restore(); }
    expect(sent).toHaveLength(0);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
  });

  it('権利を取った後・送る前に別の店が手で止めたら、読む時に両方の店へ重なりを出し、自動で止め直さない', async () => {
    seedStop({ until: EXPIRES });
    addStoreWithTenant('store-b', 'account-b', true);
    at(EXPIRES);
    const restore = aroundClaim({ after: async () => {
      const manual = await sendManualIntake(env, STORE_B, 'demaecan', { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
      expect(manual).toMatchObject({ kind: 'applied', reach: 'delivered' });
    } });
    try {
      await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES);
    } finally { restore(); }
    expect(sent).toEqual([{ service: 'demaecan', action: 'stop', stopUntil: EXPIRES + 3600 }, { service: 'demaecan', action: 'resume' }]);
    expect(remote.demaecan).toBe('open');
    const views = await Promise.all(['store-shibuya', 'store-b'].map((id) => viewOf(id, EXPIRES + 1)));
    expect(views.map((view) => [view.sync, view.checkReason])).toEqual([['needs_check', 'overlap'], ['needs_check', 'overlap']]);
    at(EXPIRES + 120);
    await sweep();
    await sweep();
    // 自動で止め直さない。後で読んでも両方の店に重なりが出たまま。
    expect(sent).toHaveLength(2);
    const later = await Promise.all(['store-shibuya', 'store-b'].map((id) => viewOf(id, EXPIRES + 120)));
    expect(later.map((view) => view.checkReason)).toEqual(['overlap', 'overlap']);
    // 重なりの記録は書かない（読む時に計算する）。
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS n FROM rt_delivery_dispatches`).get()).toEqual({ n: 3 });
  });

  it('別の店が手で送った行と重ならなければ、こちらの店は要確認にならない', async () => {
    seedState({ status: 'open', version: 2 });
    insertOp({ id: 'mine', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 1000, completedMs: 2000 });
    addStoreWithTenant('store-b', 'account-b', true);
    insertOp({ id: 'b-stop', store: 'store-b', account: 'account-b', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 1, until: NOW_SEC + 600, startedMs: 2001, completedMs: 2100 });
    expect(await viewOf('store-shibuya', NOW_SEC)).toMatchObject({ sync: 'confirmed' });
    // 返事と送り始めが同じ値なら、重なったとみなす。
    testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET started_at_ms = 2000 WHERE id = 'b-stop'`).run();
    expect(await viewOf('store-shibuya', NOW_SEC)).toMatchObject({ sync: 'needs_check', checkReason: 'overlap' });
    expect(await viewOf('store-b', NOW_SEC)).toMatchObject({ sync: 'needs_check', checkReason: 'overlap' });
    // 確かめた後の行どうしの重なりは、もう要確認にしない。
    expect((await ackSeen('demaecan')).status).toBe(200);
    expect(await viewOf('store-shibuya', NOW_SEC)).toMatchObject({ sync: 'confirmed' });
  });
});

describe('別の店の行との重なりの数え方', () => {
  it('別の店の断られた行・同じ操作の行は重なりにせず、片方の後に始めただけの行では重なりを片づけない', async () => {
    seedState({ status: 'open', version: 5 });
    addStoreWithTenant('store-b', 'account-b', true);
    const b = { store: 'store-b', account: 'account-b' };
    insertOp({ id: 'mine-resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 1000, completedMs: 2000 });
    insertOp({ id: 'b-refused-stop', ...b, action: 'intake_stop', status: 'failed', reach: 'rejected', target: 1, until: NOW_SEC + 600, startedMs: 1500, completedMs: 1600 });
    insertOp({ id: 'b-same-resume', ...b, action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 1500, completedMs: 1600 });
    expect(await viewOf('store-shibuya', NOW_SEC)).toMatchObject({ sync: 'confirmed' });
    insertOp({ id: 'mine-stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 3, until: NOW_SEC + 600, startedMs: 5000, completedMs: 5100 });
    insertOp({ id: 'b-long-resume', ...b, action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 3, startedMs: 4000, completedMs: 7000 });
    expect(await viewOf('store-shibuya', NOW_SEC)).toMatchObject({ sync: 'needs_check', checkReason: 'overlap' });
    // こちらの停止の後・別の店の再開の返事より前に始めて届いた行では、どちらが後に効いたか決まらない。
    insertOp({ id: 'mine-between', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 4, startedMs: 6000, completedMs: 6100 });
    expect(await viewOf('store-shibuya', NOW_SEC)).toMatchObject({ sync: 'needs_check', checkReason: 'overlap' });
    insertOp({ id: 'mine-after', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 5, startedMs: 7001, completedMs: 7100 });
    expect(await viewOf('store-shibuya', NOW_SEC)).toMatchObject({ sync: 'confirmed' });
  });
});

describe('版なしの行（前の版の Worker が書いた行）は読まない', () => {
  function insertLegacy(id: string, action: 'intake_stop' | 'intake_resume', status: string, createdAt: number) {
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, completed_at)
      VALUES (?, 'account-2', 'store-shibuya', 'demaecan', ?, 'service', 'demaecan', ?, 1, ?, ?, ?, ?)`)
      .run(id, action, status, createdAt, createdAt, createdAt, status === 'pending' ? null : createdAt);
  }

  it('前の版が書いた停止（版つきの停止の行が無い）は、期限が過ぎても自動で再開せず「確かめて」、［再開］で直す', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    insertLegacy('old-stop', 'intake_stop', 'succeeded', NOW_SEC - 60);
    at(EXPIRES - 1);
    expect(await viewOf('store-shibuya')).toMatchObject({ sync: 'confirmed' });
    at(EXPIRES);
    expect(await sweep()).toMatchObject({ checked: 1, attempted: 0 });
    expect(sent).toHaveLength(0);
    const listed = (await list()).demaecan!;
    expect(listed).toMatchObject({ sync: 'needs_check', checkReason: 'legacy_stop' });
    expect(listed.checkMessage).toContain('確かめてください');
    expect(listed.checkMessage).not.toContain('［再開］');
    expect((await ackSeen('demaecan')).status).toBe(409);
    expect((await resume(['demaecan'])).status).toBe(200);
    expect((await list()).demaecan).toMatchObject({ intakeStatus: 'open', sync: 'confirmed' });
  });

  it('版なしの送信中・届いた・断られた行は、自動の判断にも要確認にも使わない', async () => {
    seedStop({ until: EXPIRES });
    insertLegacy('old-pending', 'intake_stop', 'pending', NOW_SEC - 3600);
    insertLegacy('old-resume', 'intake_resume', 'succeeded', NOW_SEC);
    insertLegacy('old-refused', 'intake_resume', 'failed', EXPIRES - 10);
    expect(await viewOf('store-shibuya', NOW_SEC)).toMatchObject({ sync: 'confirmed' });
    at(EXPIRES);
    await sweep();
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
    expect(testDb.raw.prepare(`SELECT status FROM rt_delivery_dispatches WHERE id = 'old-pending'`).get()).toEqual({ status: 'pending' });
  });
});
