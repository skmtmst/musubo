/**
 * 受付の自動送信のうち、同じ接続を使う別の店との重なり・共有の照合の確かめ待ち・前の版の Worker が書いた行（版なし）の決まり。
 */
import { describe, expect, it, vi } from 'vitest';
import { intakeViews, sendManualIntake, syncIntake } from '../services/restaurant-delivery-intake-sync.js';
import {
  ackSeen, addStoreWithTenant, afterFirstSnapshot, at, env, EXPIRES, insertOp, io, lastSent, list, NOW_SEC, ok, remote, resume, seedNeedsCheck, seedState, sent, state, sweep, syncOf, testDb,
  installIntakeHarness, type ListedService,
} from './restaurant-delivery-intake-sync.harness.js';

installIntakeHarness();

describe('自動の再開と別の店の手動の操作が重なる時・版なしの行が来る時', () => {
  const viewOf = async (storeId: string) => (await intakeViews(env, storeId, ['demaecan'], Math.floor(Date.now() / 1000))).get('demaecan')!;

  it.each(['確認の読み取り', '相手への印の保存'])('自動再開が届いた後に%sが一度だけ失敗しても両店に要確認が残る', async failure => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    addStoreWithTenant('store-b', 'account-b', true);
    at(EXPIRES);
    const prepare = testDb.db.prepare.bind(testDb.db);
    let failed = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      // 共有の照合は印の保存と同じ batch に入れたので、その batch の最初の文を一度だけ失敗させる。
      if (failure === '確認の読み取り' && !failed && sql.includes('SELECT DISTINCT o.store_id, o.account_id')) {
        failed = true;
        throw new Error('一時的な読み取り失敗');
      }
      return prepare(sql);
    });
    if (failure === '相手への印の保存') {
      testDb.raw.exec(`CREATE TRIGGER overlap_failure BEFORE INSERT ON rt_delivery_dispatches
        WHEN NEW.error_code='delivery_shared_overlap' BEGIN SELECT RAISE(ABORT, '一時的な書き込み失敗'); END`);
    }
    io.replies = [async () => {
      const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
        { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
      expect(manual).toMatchObject({ kind: 'applied' });
      return ok();
    }];
    try {
      expect(await sweep()).toMatchObject({ failed: 1 });
    } finally {
      spy.mockRestore();
      testDb.raw.exec('DROP TRIGGER IF EXISTS overlap_failure');
    }
    expect(remote.demaecan).toBe('open');
    expect(sent.map(row => row.action)).toEqual(['resume', 'stop']);
    at(EXPIRES + 120);
    await sweep();
    await sweep();
    expect(sent).toHaveLength(2);
    const views = await Promise.all(['store-shibuya', 'store-b'].map(viewOf));
    expect(views.map(v => [v.sync, v.checkReason])).toEqual([
      ['needs_check', 'shared_overwrite'], ['needs_check', 'shared_overwrite'],
    ]);
  });

  it('自動の補正停止と別店の手動再開が重なっても理由は両店とも shared_overwrite', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 2 });
    insertOp({ id: 'late-resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1,
      startedMs: NOW_SEC * 1000, completedMs: NOW_SEC * 1000 + 1 });
    addStoreWithTenant('store-b', 'account-b', true);
    io.replies = [async () => {
      const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
        { action: 'intake_resume' }, NOW_SEC, { requestedBy: 'owner-1' });
      expect(manual).toMatchObject({ kind: 'applied' });
      return ok();
    }];
    expect(await sweep()).toMatchObject({ attempted: 1, failed: 0 });
    expect(remote.demaecan).toBe('stopped');
    expect(sent.map(row => row.action)).toEqual(['stop', 'resume']);
    const views = await Promise.all(['store-shibuya', 'store-b'].map(viewOf));
    expect(views.map(v => [v.sync, v.checkReason])).toEqual([
      ['needs_check', 'shared_overwrite'], ['needs_check', 'shared_overwrite'],
    ]);
  });

  it('旧版の408相当は61秒後も確認されていなければ自動で補正しない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 2 });
    insertOp({ id: 'current-stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 2,
      until: EXPIRES, startedMs: NOW_SEC * 1000, completedMs: NOW_SEC * 1000 + 1 });
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, completed_at, error_code)
      VALUES ('old-408','account-2','store-shibuya','demaecan','intake_resume','service','demaecan','failed',1,?,?,?,?,'delivery_rejected')`)
      .run(...Array(4).fill(NOW_SEC + 1));
    at(NOW_SEC + 62);
    expect(await sweep()).toMatchObject({ attempted: 0 });
    expect(sent).toEqual([]);
    expect(await viewOf('store-shibuya')).toMatchObject({ busy: false, autoHold: true, sync: 'needs_check', checkReason: 'unconfirmed' });
  });

  it('確認済みの後から来た版なしの失敗は未確認のまま止める', async () => {
    seedNeedsCheck();
    expect((await ackSeen('demaecan')).status).toBe(200);
    expect(state('demaecan')?.checked_through_version).toBe(3);
    at(NOW_SEC + 1);
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, completed_at, error_code)
      VALUES ('old-after-check','account-2','store-shibuya','demaecan','intake_resume','service','demaecan','failed',1,?,?,?,?,'delivery_rejected')`)
      .run(...Array(4).fill(NOW_SEC + 1));
    remote.demaecan = 'open';
    at(NOW_SEC + 62);
    await sweep();
    const view = await viewOf('store-shibuya');
    expect({ sent, autoHold: view.autoHold, sync: view.sync, reason: view.checkReason }).toEqual({
      sent: [], autoHold: true, sync: 'needs_check', reason: 'unconfirmed',
    });
  });
});

describe('確かめ待ち（自動の送信の共有の照合）', () => {
  it('照合の batch が落ちたら確かめ待ちのまま残り、そろったと出さず確認も通さず、次の見回りが照合だけをやり直す', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    at(EXPIRES);
    const prepare = testDb.db.prepare.bind(testDb.db);
    let failed = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!failed && sql.includes('SELECT DISTINCT o.store_id, o.account_id')) {
        failed = true;
        throw new Error('一時的な書き込み失敗');
      }
      return prepare(sql);
    });
    try {
      expect(await sweep()).toMatchObject({ failed: 1 });
    } finally {
      spy.mockRestore();
    }
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    const pendingCode = () => testDb.raw.prepare(`SELECT COUNT(*) AS n FROM rt_delivery_dispatches
      WHERE error_code = 'delivery_overlap_pending'`).get() as { n: number };
    expect(pendingCode().n).toBe(1);
    // 読むだけの表示（一覧の読み込みは照合のやり直しを始めるので、ここでは使わない）。
    const viewAt = async (time: number) => (await intakeViews(env, 'store-shibuya', ['demaecan'], time)).get('demaecan')!;
    const during = await viewAt(EXPIRES);
    expect(during).toMatchObject({ sync: 'sending', settled: false, checking: true });
    const pressed = await ackSeen('demaecan', { ...during, sync: during.sync } as unknown as ListedService & { checkMark?: number });
    expect(pressed.status).toBe(409);
    expect(await pressed.json()).toMatchObject({ code: 'INTAKE_SENDING' });
    expect(state('demaecan')?.checked_through_version ?? null).toBeNull();
    expect(await viewAt(EXPIRES + 61)).toMatchObject({ sync: 'needs_check', checkReason: 'unconfirmed' });
    at(EXPIRES + 61);
    await sweep();
    expect(sent).toHaveLength(1);
    expect(pendingCode().n).toBe(0);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    expect(state('demaecan')).toMatchObject({ intake_status: 'open', needs_check_since: null });
  });

  it('返事の記録が書けずに送信中のまま残っても、閉じた後に確かめ待ちから照合をやり直し、両店に重なりを出す（送り直さない）', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    addStoreWithTenant('store-b', 'account-b', true);
    at(EXPIRES);
    const prepare = testDb.db.prepare.bind(testDb.db);
    // 返事の記録は、別の店の手動の操作（相手へ送っている間に終わる）が1回目、自動の再開が2回目。2回目だけを失敗させる。
    let finishes = 0;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('SET status = ?, error_code = CASE') && ++finishes === 2) throw new Error('一時的な書き込み失敗');
      return prepare(sql);
    });
    io.replies = [async () => {
      const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
        { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
      expect(manual).toMatchObject({ kind: 'applied' });
      return ok();
    }];
    try {
      await sweep();
    } finally {
      spy.mockRestore();
    }
    expect(finishes).toBe(2);
    expect(testDb.raw.prepare("SELECT status, error_code FROM rt_delivery_dispatches WHERE store_id = 'store-shibuya'").get())
      .toMatchObject({ status: 'pending', error_code: 'delivery_overlap_pending' });
    at(EXPIRES + 61);
    await sweep();
    await sweep();
    expect(sent.map(row => row.action)).toEqual(['resume', 'stop']);
    const views = await Promise.all(['store-shibuya', 'store-b'].map(async id =>
      (await intakeViews(env, id, ['demaecan'], EXPIRES + 61)).get('demaecan')!));
    expect(views.map(v => [v.sync, v.checkReason])).toEqual([
      ['needs_check', 'shared_overwrite'], ['needs_check', 'shared_overwrite'],
    ]);
  });

  it('補正の停止で照合が落ちたら、状態とそろっていても確かめ待ちの間はそろったと出さない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 2 });
    insertOp({ id: 'late-resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1,
      startedMs: NOW_SEC * 1000, completedMs: NOW_SEC * 1000 + 1 });
    const prepare = testDb.db.prepare.bind(testDb.db);
    let failed = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!failed && sql.includes('SELECT DISTINCT o.store_id, o.account_id')) {
        failed = true;
        throw new Error('一時的な書き込み失敗');
      }
      return prepare(sql);
    });
    try {
      await sweep();
    } finally {
      spy.mockRestore();
    }
    expect(sent).toEqual([{ service: 'demaecan', action: 'stop', stopUntil: EXPIRES }]);
    expect((await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC)).get('demaecan'))
      .toMatchObject({ sync: 'sending', settled: false, checking: true });
    // 期限の過ぎた停止も、そろっていない操作も無いので、毎分の処理は確かめ待ちの行だけを手がかりに拾う。
    at(NOW_SEC + 61);
    await sweep();
    expect(sent).toHaveLength(1);
    expect((await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC + 61)).get('demaecan'))
      .toMatchObject({ sync: 'confirmed', checking: false });
  });

  it('同じ接続の別の店に確かめ待ちが残る間は、こちらの店もそろったと出さず、確かめましたも通さない', async () => {
    seedState({ status: 'open', version: 1 });
    insertOp({ id: 'mine', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1, startedMs: 1, completedMs: 2 });
    addStoreWithTenant('store-b', 'account-b', true);
    insertOp({ id: 'b-checking', store: 'store-b', account: 'account-b', action: 'intake_resume', status: 'succeeded', reach: 'delivered',
      target: 1, startedMs: 3, completedMs: 4 });
    testDb.raw.prepare("UPDATE rt_delivery_dispatches SET error_code = 'delivery_overlap_pending' WHERE id = 'b-checking'").run();
    const view = (await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC)).get('demaecan')!;
    // 共有の接続なので、そろっていない間は自動で送れない印（要確認）になる。そろったとは出さない。
    expect(view).toMatchObject({ sync: 'needs_check', settled: false });
    const pressed = await ackSeen('demaecan', { ...view } as unknown as ListedService & { checkMark?: number });
    expect(pressed.status).toBe(409);
    expect(await pressed.json()).toMatchObject({ code: 'INTAKE_SENDING' });
    testDb.raw.prepare("UPDATE rt_delivery_dispatches SET error_code = NULL WHERE id = 'b-checking'").run();
    expect((await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC)).get('demaecan')).toMatchObject({ sync: 'confirmed' });
  });
});

describe('版なしの行（版を数に直して比べない）', () => {
  function insertLegacy(id: string, action: 'intake_stop' | 'intake_resume', status: string, createdAt: number) {
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, completed_at)
      VALUES (?, 'account-2', 'store-shibuya', 'demaecan', ?, 'service', 'demaecan', ?, 1, ?, ?, ?, ?)`)
      .run(id, action, status, createdAt, createdAt, createdAt, status === 'pending' ? null : createdAt);
  }
  const viewAt = async (time: number) => (await intakeViews(env, 'store-shibuya', ['demaecan'], time)).get('demaecan')!;

  it('［確かめました］で足す境目の行より前に書かれた版なしの行では、自動を止めず要確認にもしない', async () => {
    seedState({ status: 'open', version: 1 });
    insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1, startedMs: 1, completedMs: 2 });
    insertLegacy('old-stop', 'intake_stop', 'succeeded', NOW_SEC + 1);
    expect(await viewAt(NOW_SEC + 2)).toMatchObject({ sync: 'needs_check', checkReason: 'unconfirmed', autoHold: true });
    at(NOW_SEC + 2);
    expect((await ackSeen('demaecan', { ...(await viewAt(NOW_SEC + 2)) } as unknown as ListedService & { checkMark?: number })).status).toBe(200);
    expect(await viewAt(NOW_SEC + 3)).toMatchObject({ sync: 'confirmed', needsCheck: false, autoHold: false });
  });

  it('望む状態と同じ版なしの失敗は、自動の送り直しの間隔に数えない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 1, until: EXPIRES, startedMs: 1, completedMs: 2 });
    insertLegacy('old-resume', 'intake_resume', 'failed', EXPIRES - 10);
    at(EXPIRES);
    await sweep();
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
  });

  it('送っている途中の版なしの行がある間は、画面の判定を通っても確かめましたを通さない', async () => {
    seedNeedsCheck();
    const seen = await viewAt(NOW_SEC);
    insertLegacy('old-pending', 'intake_resume', 'pending', NOW_SEC);
    const pressed = await ackSeen('demaecan', { ...seen, checkMark: seen.checkMark + 1 } as unknown as ListedService & { checkMark?: number });
    expect(pressed.status).toBe(409);
    expect(state('demaecan')?.checked_through_version ?? null).toBeNull();
  });

  it('後から今の状態の操作が届いていても、確認していない版なしの行は毎分の処理が拾って要確認の印を付ける', async () => {
    seedState({ status: 'open', version: 2 });
    insertLegacy('old-stop', 'intake_stop', 'succeeded', NOW_SEC + 20);
    insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2,
      startedMs: (NOW_SEC + 90) * 1000, completedMs: (NOW_SEC + 90) * 1000 + 1, createdAt: NOW_SEC + 70 });
    at(NOW_SEC + 100);
    await sweep();
    expect(sent).toEqual([]);
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
  });

  it('新しい行が300件を超えても、確認していない版なしの行を読み落とさない', async () => {
    seedState({ status: 'open', version: 1 });
    insertOp({ id: 'resume-1', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1, startedMs: 1, completedMs: 2 });
    insertLegacy('old-stop', 'intake_stop', 'succeeded', NOW_SEC + 1);
    insertOp({ id: 'resume-2', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1,
      startedMs: (NOW_SEC + 100) * 1000, completedMs: (NOW_SEC + 100) * 1000 + 1, createdAt: NOW_SEC + 100 });
    for (let index = 0; index < 300; index++) {
      insertOp({ id: `refused-${index}`, action: 'intake_resume', status: 'failed', reach: 'rejected', target: 1,
        startedMs: (NOW_SEC + 101) * 1000 + index * 2, completedMs: (NOW_SEC + 101) * 1000 + index * 2 + 1, createdAt: NOW_SEC + 101 });
    }
    expect(await viewAt(NOW_SEC + 200)).toMatchObject({ sync: 'needs_check', checkReason: 'unconfirmed', autoHold: true });
  });

  it('確認済みの重なりの印は、もう要確認にしない', async () => {
    seedState({ status: 'open', version: 2 });
    testDb.raw.prepare("UPDATE rt_delivery_service_states SET checked_through_version = 2 WHERE store_id = 'store-shibuya'").run();
    insertOp({ id: 'overlap', action: 'intake_resume', status: 'failed', reach: 'unknown', target: 2, startedMs: 1, completedMs: 2 });
    testDb.raw.prepare("UPDATE rt_delivery_dispatches SET error_code = 'delivery_shared_overlap' WHERE id = 'overlap'").run();
    insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 3, completedMs: 4 });
    expect(await viewAt(NOW_SEC)).toMatchObject({ sync: 'confirmed', checkReason: null });
  });
});

describe('店を区別できない接続（環境×サービスで1つ）', () => {
  it('止めた統括・保管したアカウントの店でも、同じサービスを使ったことがあれば自動では送らず要確認（理由だけ返す）', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    addStoreWithTenant('store-z', 'account-z', false);
    testDb.raw.prepare(`UPDATE tenants SET status = 'suspended' WHERE id = 'tenant-store-z'`).run();
    testDb.raw.prepare(`UPDATE line_accounts SET archived_at = ?, is_active = 0 WHERE id = 'account-z'`).run(NOW_SEC);
    insertOp({ id: 'z-old', store: 'store-z', account: 'account-z', action: 'intake_stop', status: 'failed', reach: 'rejected', target: 1, until: NOW_SEC + 60, startedMs: 1, completedMs: 2, createdAt: NOW_SEC - 86_400 * 30 });
    at(EXPIRES);
    expect(await sweep()).toMatchObject({ attempted: 0 });
    expect(sent).toHaveLength(0);
    const listed = (await list()).demaecan as ListedService & { checkReason?: string };
    expect(listed).toMatchObject({ sync: 'needs_check', checkReason: 'auto_blocked' });
    expect(JSON.stringify(listed)).not.toMatch(/store-z|account-z|別の/);
    const since = state('demaecan')?.needs_check_since;
    expect(since).not.toBeNull();
    at(EXPIRES + 600);
    await sweep();
    expect(state('demaecan')?.needs_check_since).toBe(since);
    const pressed = await ackSeen('demaecan');
    expect(pressed.status).toBe(409);
    expect(await pressed.json()).toMatchObject({ code: 'INTAKE_AUTO_BLOCKED' });
  });

  it('読んだ後・送り始める前に2店目がつながったら、自動では送らない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    addStoreWithTenant('store-b', 'account-b', true);
    at(EXPIRES);
    const restore = afterFirstSnapshot(async () => {
      seedState({ store: 'store-b', account: 'account-b', status: 'open', version: 1 });
    });
    try {
      expect((await syncIntake(env, { id: 'store-shibuya', lineAccountId: 'account-2' }, 'demaecan', EXPIRES)).attempts).toBe(0);
    } finally {
      restore();
    }
    expect(sent).toHaveLength(0);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
  });

  it('独立R3：自動再開の台帳の直後に別店が手動で停止したら、別店を開かない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    addStoreWithTenant('store-b', 'account-b', true);
    at(EXPIRES);
    const prepare = testDb.db.prepare.bind(testDb.db);
    let interrupted = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      const stmt = prepare(sql);
      if (!sql.startsWith('INSERT INTO rt_delivery_dispatches') || !sql.includes("'intake_resume'") || !sql.includes('NOT EXISTS')) return stmt;
      const bind = stmt.bind.bind(stmt);
      stmt.bind = (...values) => {
        const bound = bind(...values);
        const run = bound.run.bind(bound);
        bound.run = async <T = unknown>() => {
          const result = await run<T>();
          if (!interrupted && result.meta.changes === 1) {
            interrupted = true;
            const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
              { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
            expect(manual).toMatchObject({ kind: 'applied' });
          }
          return result;
        };
        return bound;
      };
      return stmt;
    });
    try {
      await syncIntake(env, { id: 'store-shibuya', lineAccountId: 'account-2' }, 'demaecan', EXPIRES);
    } finally {
      spy.mockRestore();
    }
    expect(remote.demaecan).toBe('stopped');
    expect(sent).toEqual([{ service: 'demaecan', action: 'stop', stopUntil: EXPIRES + 3600 }]);
  });

  it('送る直前の確かめの後に別店が手動で停止しても、送った後の確かめで両方の店を要確認にし（1回だけ）、自動で止め直さない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    addStoreWithTenant('store-b', 'account-b', true);
    at(EXPIRES);
    const prepare = testDb.db.prepare.bind(testDb.db);
    let interrupted = false;
    // 直前の確かめ（AS other_store）が「ほかの店なし」と答えた後、HTTP の前に店Bの手動の停止を割り込ませる（防げない1秒未満の隙間）。
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      const stmt = prepare(sql);
      if (!sql.includes('AS other_store')) return stmt;
      const bind = stmt.bind.bind(stmt);
      stmt.bind = (...values) => {
        const bound = bind(...values);
        const first = bound.first.bind(bound);
        bound.first = (async () => {
          const result = await first();
          if (!interrupted) {
            interrupted = true;
            const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
              { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
            expect(manual).toMatchObject({ kind: 'applied' });
          }
          return result;
        }) as typeof bound.first;
        return bound;
      };
      return stmt;
    });
    try {
      await syncIntake(env, { id: 'store-shibuya', lineAccountId: 'account-2' }, 'demaecan', EXPIRES);
    } finally {
      spy.mockRestore();
    }
    expect(sent).toEqual([{ service: 'demaecan', action: 'stop', stopUntil: EXPIRES + 3600 }, { service: 'demaecan', action: 'resume' }]);
    const viewOf = async (storeId: string) => (await intakeViews(env, storeId, ['demaecan'], EXPIRES + 1)).get('demaecan')!;
    expect(await viewOf('store-shibuya')).toMatchObject({ sync: 'needs_check', checkReason: 'shared_overwrite' });
    expect(await viewOf('store-b')).toMatchObject({ sync: 'needs_check', checkReason: 'shared_overwrite' });
    at(EXPIRES + 120);
    await sweep();
    await sweep();
    // 自動で止め直さない・知らせ（店Bの要確認の記録）は1回だけ。
    expect(sent).toHaveLength(2);
    const marks = testDb.raw.prepare(`SELECT store_id, COUNT(*) AS n FROM rt_delivery_dispatches WHERE error_code = 'delivery_shared_overlap' GROUP BY store_id ORDER BY store_id`).all();
    expect(marks).toEqual([{ store_id: 'store-b', n: 1 }, { store_id: 'store-shibuya', n: 1 }]);
    const since = testDb.raw.prepare(`SELECT store_id, needs_check_since FROM rt_delivery_service_states WHERE service = 'demaecan' ORDER BY store_id`).all() as Array<{ needs_check_since: number | null }>;
    expect(since.every((row) => row.needs_check_since !== null)).toBe(true);
  });

  it('補正の停止（自動の停止）も、別の店が使う接続では送らない。手で押した停止・再開は今までどおり送る', async () => {
    seedState({ status: 'stopped', until: NOW_SEC + 6 * 3600, version: 3 });
    insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 100, completedMs: 300, createdAt: NOW_SEC - 30 });
    insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 3, until: NOW_SEC + 6 * 3600, startedMs: 200, completedMs: 250, createdAt: NOW_SEC - 30 });
    addStoreWithTenant('store-b', 'account-b', true);
    seedState({ store: 'store-b', account: 'account-b', status: 'open', version: 1 });
    await sweep();
    expect(sent).toHaveLength(0);
    expect(((await list()).demaecan as ListedService & { checkReason?: string }).checkReason).toBe('auto_blocked');
    expect((await resume(['demaecan'])).status).toBe(200);
    expect(lastSent('demaecan')).toMatchObject({ action: 'resume' });
  });
});
