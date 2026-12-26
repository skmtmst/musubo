/**
 * 受付の停止・再開を、版つきの台帳と DB の時刻でそろえる決まり。実 SQLite で状態と台帳を確かめ、外部通信だけを差し替える。
 * 相手の受付（remote）は、届いた順に最後の操作が勝つ相手として真似る。
 * 自動で送るのは期限の過ぎた停止の再開だけ。結果が分からない操作は送り直さず「確かめて」にする。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Miniflare } from 'miniflare';
import { INTAKE_CHECK_MESSAGES, INTAKE_SENDING_SECONDS, intakeViews, sweepIntakeSync, syncIntake } from '../services/restaurant-delivery-intake-sync.js';
import {
  ack, ackSeen, addStoreWithTenant, aroundClaim, at, backgroundCtx, busy, env, EXPIRES, gated, insertAutoResume, insertOp, io, list, NOW_SEC, ok, refused, remote, resume,
  seedNeedsCheck, seedState, seedStop, sent, setUp, state, stop, sweep, syncOf, testDb, timeout, appliesThenTimesOut,
  installIntakeHarness, type ListedService, type Service,
} from './restaurant-delivery-intake-sync.harness.js';

installIntakeHarness();

const SHIBUYA = { id: 'store-shibuya', lineAccountId: 'account-2' };
const viewAt = async (time: number, service: Service = 'demaecan') => (await intakeViews(env, 'store-shibuya', [service], time)).get(service)!;

describe('手動と自動が重なった時', () => {
  it('再開を送っている間に停止が200になり、その後に再開も200なら、自動では直さず両方を「確かめて」にする', async () => {
    await (await stop(['demaecan'])).json();
    const slow = gated();
    io.replies = [slow.reply];
    const resuming = resume(['demaecan']);
    await vi.waitFor(() => expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(1));
    at(NOW_SEC + 5);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    slow.release();
    expect((await resuming).status).toBe(409);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: NOW_SEC + 5 + 3600 });
    // 相手では後から届いた再開が効いている。直す送信はせず、どちらが後に届いたか分からないと知らせる。
    expect(remote.demaecan).toBe('open');
    expect(sent).toHaveLength(3);
    expect((await list()).demaecan).toMatchObject({ sync: 'needs_check', checkReason: 'overlap', checkMessage: INTAKE_CHECK_MESSAGES.overlap });
    expect(sent).toHaveLength(3);
  });

  it('手動の再開が断られた同じ秒に2つの画面が読んでも、自動の再開は1回だけ送る', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    io.replies = [refused];
    expect((await resume(['demaecan'])).status).toBe(503);
    // 断られた手動の操作は状態を変えない（版も進めない）。
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', version: 1 });
    const background = backgroundCtx();
    await Promise.all([list(background.ctx), list(background.ctx)]);
    await background.done();
    expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(2);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
  });

  it('権利を取る前にほかの試みが行を書いたら、こちらは送らず、次の回に送る', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    const restore = aroundClaim({ before: async () => {
      insertOp({ id: 'other', action: 'intake_resume', status: 'failed', reach: 'rejected', target: 2, startedMs: 1, completedMs: 2, createdAt: EXPIRES });
    } });
    try {
      expect((await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES)).attempts).toBe(0);
    } finally { restore(); }
    expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(0);
    at(EXPIRES + 60);
    await sweepIntakeSync(env, async () => true);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
    expect(remote.demaecan).toBe('open');
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
  });

  it('権利を取る前に読んだ処理が2つあっても、送るのは先に権利を取った1つだけ', async () => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    let other: { attempts: number } | undefined;
    const restore = aroundClaim({ before: async () => { other = await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES); } });
    let first: { attempts: number };
    try {
      first = await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES);
    } finally { restore(); }
    expect(other?.attempts).toBe(1);
    expect(first.attempts).toBe(0);
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
  });

  it('届いた自動の再開の受付中の保存が一度落ちても、再開を2回送らず、次の読み込みで同じ条件で書く', async () => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    const prepare = testDb.db.prepare.bind(testDb.db);
    let failed = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!failed && sql.includes('a.target_version = rt_delivery_service_states.version + 1')) {
        failed = true;
        throw new Error('D1_ERROR: timeout');
      }
      return prepare(sql);
    });
    try {
      await expect(syncIntake(env, SHIBUYA, 'demaecan', EXPIRES)).rejects.toThrow('D1_ERROR');
    } finally { spy.mockRestore(); }
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', version: 1 });
    expect(await viewAt(EXPIRES)).toMatchObject({ sync: 'sending', saveDue: true, autoDue: false });
    at(EXPIRES + 1);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
  });

  it('届いた自動の再開の受付中を2つの処理が同時に書いても、版は1つしか進まない', async () => {
    seedStop({ until: EXPIRES });
    insertAutoResume({ id: 'auto', until: EXPIRES, status: 'succeeded', reach: 'delivered', createdAt: EXPIRES });
    at(EXPIRES + 1);
    const results = await Promise.all([syncIntake(env, SHIBUYA, 'demaecan', EXPIRES + 1), syncIntake(env, SHIBUYA, 'demaecan', EXPIRES + 1)]);
    expect(results.map((result) => result.attempts)).toEqual([0, 0]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
    expect(sent).toHaveLength(0);
  });

  it('自動の再開の権利を取った後に手で止めると、送らずに断り（409）、届いた再開の受付中を書く', async () => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    const restore = aroundClaim({ after: async () => {
      const pressed = await stop(['demaecan'], '60m');
      expect(pressed.status).toBe(409);
      expect(await pressed.json()).toMatchObject({ code: 'INTAKE_AUTO_SENDING', autoSending: ['demaecan'], stopped: [], data: { autoSending: ['demaecan'], stopped: [], failed: [] } });
    } });
    try {
      await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES);
    } finally { restore(); }
    expect(sent.map((entry) => entry.action)).toEqual(['resume']);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
  });
});

describe('結果が分からない・送信者が落ちた・DB の記録が書けない', () => {
  it('返事の記録が書けなかった手動の停止は 202（確認中）で、送り直さず、送る権利の期限の後に「停止が届いたか分からない」にする', async () => {
    const original = testDb.db.prepare.bind(testDb.db);
    let failed = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!failed && sql.includes("WHERE id = ? AND status = 'pending'")) {
        failed = true;
        throw new Error('D1_ERROR: timeout');
      }
      return original(sql);
    });
    let response: Response;
    try {
      response = await stop(['demaecan']);
    } finally { spy.mockRestore(); }
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ stopped: ['demaecan'], sync: { demaecan: 'sending' } });
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
    at(NOW_SEC + INTAKE_SENDING_SECONDS - 1);
    expect(syncOf(await list(), 'demaecan')).toBe('sending');
    at(NOW_SEC + INTAKE_SENDING_SECONDS);
    expect((await list()).demaecan).toMatchObject({ sync: 'needs_check', checkReason: 'stop_unconfirmed' });
    await sweep();
    expect(sent).toHaveLength(1);
    expect(testDb.raw.prepare(`SELECT status, reach, error_code FROM rt_delivery_dispatches`).get())
      .toEqual({ status: 'failed', reach: 'unknown', error_code: 'delivery_sender_lost' });
  });

  it('時間切れの手動の停止は 202 で返し、送り直さず、注文が入り続け得ると知らせる', async () => {
    io.replies = [timeout];
    const response = await stop(['demaecan']);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ sync: { demaecan: 'needs_check' } });
    const listed = (await list()).demaecan!;
    expect(listed).toMatchObject({ sync: 'needs_check', checkReason: 'stop_unconfirmed' });
    expect(listed.checkMessage).toContain('停止');
    expect(listed.checkMessage).toContain('注文が入り続けている');
    at(NOW_SEC + 600);
    await sweep();
    await list();
    expect(sent).toHaveLength(1);
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
  });

  it('時間切れの手動の再開も送り直さず、「再開が届いたか分からない」と知らせる', async () => {
    await stop(['demaecan']);
    io.replies = [timeout];
    at(NOW_SEC + 10);
    expect((await resume(['demaecan'])).status).toBe(202);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
    const listed = (await list()).demaecan!;
    expect(listed).toMatchObject({ sync: 'needs_check', checkReason: 'resume_unconfirmed', checkMessage: INTAKE_CHECK_MESSAGES.resume_unconfirmed });
    expect(listed.checkMessage).toContain('再開');
    await sweep();
    expect(sent).toHaveLength(2);
  });

  it('送信者が落ちて自動の再開の送信中の行が残ったら、送り直さず、送る権利の期限の後に「再開が届いたか分からない」にする', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    insertAutoResume({ id: 'crashed', until: EXPIRES, status: 'pending', reach: null, completedMs: null, createdAt: EXPIRES });
    at(EXPIRES + INTAKE_SENDING_SECONDS - 1);
    expect(syncOf(await list(), 'demaecan')).toBe('sending');
    expect(sent).toHaveLength(1);
    at(EXPIRES + INTAKE_SENDING_SECONDS);
    const background = backgroundCtx();
    await Promise.all([list(background.ctx), list(background.ctx)]);
    await background.done();
    await sweep();
    expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(0);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
    expect((await list()).demaecan).toMatchObject({ sync: 'needs_check', checkReason: 'resume_unconfirmed' });
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
  });

  it('自動の再開に結果の分からない試みが一度でもあれば、その停止には権利を取らない', async () => {
    seedStop({ until: EXPIRES });
    insertAutoResume({ id: 'unknown', until: EXPIRES, status: 'retryable_failed', reach: 'unknown', createdAt: EXPIRES });
    insertAutoResume({ id: 'refused', until: EXPIRES, status: 'failed', reach: 'rejected', createdAt: EXPIRES });
    at(EXPIRES + 3600);
    expect(await sweep()).toMatchObject({ attempted: 0 });
    expect(sent).toHaveLength(0);
    expect(await viewAt(EXPIRES + 3600)).toMatchObject({ autoDue: false, sync: 'needs_check', checkReason: 'resume_unconfirmed' });
  });
});

describe('要確認と［確かめました］', () => {
  /** 自動の再開が時間切れ（相手で開いたか分からない）になった後に、手動で止め直す。 */
  async function unknownResumeThenStop(): Promise<number> {
    await stop(['demaecan']);
    at(EXPIRES);
    io.replies = [timeout];
    await list();
    at(EXPIRES + 10);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    return state('demaecan')!.version;
  }

  it('止め直しが200でも、開いたか分からない再開が残る間は要確認のまま（押し直し・時間がたっても消えない）', async () => {
    await unknownResumeThenStop();
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
    at(EXPIRES + 20);
    const again = await stop(['demaecan'], '60m');
    expect(await again.json()).toMatchObject({ sync: { demaecan: 'needs_check' } });
    at(EXPIRES + 20 + 50 * 60);
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
    // 新しい停止の期限が過ぎて自動の再開を送る番になっても（相手に断られて停止のまま）、それだけでは消えない。
    at(EXPIRES + 20 + 60 * 60);
    io.replies = [refused];
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
    expect(sent.at(-1)).toMatchObject({ action: 'resume' });
  });

  it('［確かめました］で要確認が消え、誰がいつ押したかを監査に残す', async () => {
    const version = await unknownResumeThenStop();
    const response = await ack('demaecan', version);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, sync: 'confirmed', version: version + 1, checkReason: null, checkMessage: null });
    expect(state('demaecan')).toMatchObject({ needs_check_since: null, checked_through_version: version + 1 });
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    await vi.waitFor(() => expect(testDb.raw.prepare(`SELECT actor_principal_id, created_at FROM audit_events WHERE action = 'restaurant.delivery.intake.check_confirmed'`).all())
      .toEqual([expect.objectContaining({ actor_principal_id: 'owner-1' })]));
  });

  it('同じ秒に［確かめました］を2回押しても、版は1つだけ進み、台帳の行は増えない', async () => {
    const version = await unknownResumeThenStop();
    const seen = (await list()).demaecan!;
    const rows = () => (testDb.raw.prepare('SELECT COUNT(*) AS n FROM rt_delivery_dispatches').get() as { n: number }).n;
    const before = rows();
    const responses = await Promise.all([ackSeen('demaecan', seen), ackSeen('demaecan', seen)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(state('demaecan')).toMatchObject({ version: version + 1, checked_through_version: version + 1 });
    expect(rows()).toBe(before);
    expect((await list()).demaecan?.checkMark).toBe(seen.checkMark);
  });

  it('停止の期限が過ぎている時は［確かめました］を通さず、［再開］を押してもらう', async () => {
    seedNeedsCheck();
    at(NOW_SEC + 3600);
    io.readOnly = true;
    const seen = (await list()).demaecan!;
    expect(seen.sync).toBe('needs_check');
    io.readOnly = false;
    const response = await ackSeen('demaecan', seen);
    expect(response.status).toBe(409);
    const body = await response.json() as { code: string; error: string };
    expect(body.code).toBe('INTAKE_AUTO_BLOCKED');
    expect(JSON.stringify(body)).toContain('［再開］を押してください');
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });

  it('望む状態が変わって、分からない操作と同じ結果になったら要確認は消える（押さなくてよい）', async () => {
    await unknownResumeThenStop();
    expect((await resume(['demaecan'])).status).toBe(200);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
  });

  it('分からない停止は、その返事より後に始めて届いた同じ停止でだけ片づく（前に始めた物では片づかない）', async () => {
    seedState({ status: 'stopped', until: NOW_SEC + 600, version: 2 });
    insertOp({ id: 'unknown-stop', action: 'intake_stop', status: 'retryable_failed', reach: 'unknown', target: 1, until: NOW_SEC + 600, startedMs: 1000, completedMs: 2000 });
    insertOp({ id: 'same-stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 2, until: NOW_SEC + 600, startedMs: 1500, completedMs: 2500 });
    expect(await viewAt(NOW_SEC)).toMatchObject({ sync: 'needs_check', checkReason: 'stop_unconfirmed' });
    testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET started_at_ms = 2001 WHERE id = 'same-stop'`).run();
    expect(await viewAt(NOW_SEC)).toMatchObject({ sync: 'confirmed' });
  });

  it('期限の違う停止どうしが重なった時は、再開を送ったとは書かず、どちらの期限が残ったか分からないと出す', async () => {
    const first = gated();
    io.replies = [first.reply];
    const stopping = stop(['demaecan']);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    at(NOW_SEC + 5);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    first.release();
    expect((await stopping).status).toBe(409);
    const listed = (await list()).demaecan!;
    expect(listed).toMatchObject({ sync: 'needs_check', checkReason: 'overlap' });
    expect(listed.checkMessage).not.toContain('再開');
    expect(listed.checkMessage).toContain('期限');
  });

  it('もう一方の自動の再開が先に断られたら、同じ版でも続けて送らない', async () => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    io.replies = [refused];
    const restore = aroundClaim({ before: () => syncIntake(env, SHIBUYA, 'demaecan', EXPIRES) });
    try {
      await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES);
    } finally { restore(); }
    expect(sent).toHaveLength(1);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', version: 1 });
  });

  it('期限の違う停止は違う結果として要確認にする（期限を相手へ送っているため）', async () => {
    io.replies = [timeout];
    expect((await stop(['demaecan'])).status).toBe(202);
    io.replies = [ok, ok];
    at(NOW_SEC + 5);
    const extended = await stop(['demaecan'], '60m');
    expect(await extended.json()).toMatchObject({ sync: { demaecan: 'needs_check' } });
  });

  it('送っている途中は確かめられない（409）。見ていた版が変わった・確かめる物が無い時も 409', async () => {
    const version = await unknownResumeThenStop();
    const slow = gated();
    io.replies = [slow.reply];
    const before = sent.length;
    const pressing = stop(['demaecan'], '60m');
    await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
    const during = await ack('demaecan', version);
    expect(during.status).toBe(409);
    expect(await during.json()).toMatchObject({ code: 'INTAKE_SENDING' });
    expect(state('demaecan')?.checked_through_version).toBeNull();
    slow.release();
    await pressing;
    const stale = await ack('demaecan', version);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'STALE_INTAKE' });
    const current = state('demaecan')!.version;
    expect((await ack('demaecan', current)).status).toBe(200);
    const nothing = await ack('demaecan', current + 1);
    expect(nothing.status).toBe(409);
    expect(await nothing.json()).toMatchObject({ code: 'NOTHING_TO_CHECK' });
  });

  it('［確かめました］は停止・再開と同じ権限（店舗管理者以上）', async () => {
    const version = await unknownResumeThenStop();
    io.role = 'staff';
    expect((await ack('demaecan', version)).status).toBe(403);
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });

  it('確かめた後に新しく分からない操作ができたら、また要確認になる', async () => {
    const version = await unknownResumeThenStop();
    expect((await ack('demaecan', version)).status).toBe(200);
    at(EXPIRES + 10 + 3600);
    io.replies = [timeout];
    await list();
    at(EXPIRES + 10 + 3600 + 5);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });

  it('一覧が読んだ後に増えた試みは、その一覧の印では確かめられない', async () => {
    seedNeedsCheck();
    const seen = await viewAt(NOW_SEC);
    expect(seen.sync).toBe('needs_check');
    insertOp({ id: 'unseen', action: 'intake_resume', status: 'failed', reach: 'unknown', target: 3, startedMs: 7000, completedMs: 8000 });
    const response = await ack('demaecan', seen.version, seen.checkMark);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'STALE_INTAKE' });
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });
});

describe('両方のサービス', () => {
  it('片方が届き、片方が分からない時は 202 で、分からない方は「停止が届いたか分からない」', async () => {
    io.replies = [ok, busy];
    const response = await stop(['demaecan', 'rocketnow']);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ stopped: ['demaecan', 'rocketnow'], sync: { demaecan: 'confirmed', rocketnow: 'needs_check' } });
    const listed = await list();
    expect(syncOf(listed, 'demaecan')).toBe('confirmed');
    expect(listed.rocketnow).toMatchObject({ sync: 'needs_check', checkReason: 'stop_unconfirmed' });
    expect(sent).toHaveLength(2);
  });

  it('停止→再開→停止を両方へ送ると、どちらも最後の操作にそろう', async () => {
    for (const [press, when] of [[() => stop(['demaecan', 'rocketnow']), 0], [() => resume(['demaecan', 'rocketnow']), 10], [() => stop(['demaecan', 'rocketnow'], '60m'), 20]] as const) {
      at(NOW_SEC + when);
      const response = await press();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ sync: { demaecan: 'confirmed', rocketnow: 'confirmed' } });
    }
    expect(remote).toEqual({ demaecan: 'stopped', rocketnow: 'stopped' });
    expect(sent).toHaveLength(6);
    expect(state('rocketnow')).toMatchObject({ intake_status: 'stopped', stop_until: NOW_SEC + 20 + 3600 });
  });
});

describe('閲覧のみ', () => {
  it('閲覧のみの人が一覧を読んでも、期限の過ぎた停止を送らない（そろい具合は見える）', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    io.readOnly = true;
    const listed = await list();
    expect(listed.demaecan).toMatchObject({ intakeStatus: 'stopped', sync: 'sending' });
    expect(sent).toHaveLength(1);
  });
});

describe('毎分の処理', () => {
  /** 接続は環境×サービスで1つ。自動で送れるよう、店ごとに別のサービスを使う（同じサービスを2店が使うと自動では送らない）。 */
  function addStore(id: string, account: string, tenantPack: boolean, service: 'ubereats' | Service) {
    const tenant = tenantPack ? '00000000-0000-4000-8000-000000000008' : '00000000-0000-4000-8000-000000000009';
    testDb.raw.prepare(`INSERT OR IGNORE INTO tenants (id, name, feature_packs) VALUES (?, '別の統括', ?)`).run(tenant, tenantPack ? '["restaurant"]' : '[]');
    testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES (?, ?, '別の店', 'token', 'secret', 1, ?)`).run(account, `ch-${account}`, tenant);
    testDb.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES (?, ?, ?, '別の会社')`).run(`org-${id}`, account, tenant);
    testDb.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
      VALUES (?, ?, '別の店', ?, '東京', 20, 'active', ?)`).run(id, `org-${id}`, id.toUpperCase(), account);
    seedStop({ store: id, account, service: service as Service, until: EXPIRES });
  }

  it('対象が無い時は何も送らずに終わる', async () => {
    expect(await sweepIntakeSync(env, async () => true)).toEqual({ checked: 0, attempted: 0, failed: 0 });
    expect(sent).toHaveLength(0);
  });

  it('期限の過ぎた停止を拾い、1回の件数の上限を守り、使っていない店は外し、1店の失敗はほかへ広げない', async () => {
    const { restaurantDeliveryAllowedForAccount } = await import('../services/tenant-features.js');
    await stop(['demaecan']);
    addStore('store-b', 'account-b', true, 'rocketnow');
    addStore('store-off', 'account-off', false, 'ubereats');
    at(EXPIRES);
    const first = await sweepIntakeSync(env, (account) => restaurantDeliveryAllowedForAccount(env, account), { limit: 1 });
    // 上限は実際に送った数で数える（対象外の店は数えない）。上限に達したら残りは次の回。
    expect(first).toMatchObject({ attempted: 1 });
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS n FROM rt_delivery_dispatches WHERE action = 'intake_resume'`).get()).toEqual({ n: 1 });
    let calls = 0;
    const result = await sweepIntakeSync(env, async (account) => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return restaurantDeliveryAllowedForAccount(env, account);
    });
    expect(result.failed).toBe(1);
    await sweepIntakeSync(env, (account) => restaurantDeliveryAllowedForAccount(env, account));
    const resumedStores = testDb.raw.prepare(`SELECT DISTINCT store_id FROM rt_delivery_dispatches WHERE action = 'intake_resume' ORDER BY store_id`).all();
    expect(resumedStores).toEqual([{ store_id: 'store-b' }, { store_id: 'store-shibuya' }]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('期限の内の落ちた送信中の停止は送り直さず、毎分の処理が「停止が届いたか分からない」の印を付ける', async () => {
    seedState({ status: 'stopped', until: NOW_SEC + 3600, version: 1 });
    insertOp({ id: 'crashed', action: 'intake_stop', status: 'pending', reach: null, target: 1, until: NOW_SEC + 3600, startedMs: 1000, createdAt: NOW_SEC - 120 });
    expect(await sweep()).toMatchObject({ checked: 1, attempted: 0 });
    expect(sent).toHaveLength(0);
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
    expect(await viewAt(NOW_SEC)).toMatchObject({ checkReason: 'stop_unconfirmed' });
  });

  it('期限の内の結果が分からない停止も送り直さず、毎分の処理が印を付ける（1日より前の行は拾わない）', async () => {
    seedState({ status: 'stopped', until: NOW_SEC + 3600, version: 1 });
    insertOp({ id: 'old', action: 'intake_stop', status: 'retryable_failed', reach: 'unknown', target: 1, until: NOW_SEC + 3600, startedMs: 1000, completedMs: 2000, createdAt: NOW_SEC - 86_401 });
    expect(await sweep()).toMatchObject({ checked: 0 });
    insertOp({ id: 'unknown', action: 'intake_stop', status: 'retryable_failed', reach: 'unknown', target: 1, until: NOW_SEC + 3600, startedMs: 3000, completedMs: 4000, createdAt: NOW_SEC - 120 });
    expect(await sweep()).toMatchObject({ checked: 1, attempted: 0 });
    expect(sent).toHaveLength(0);
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
    // 印を付けた後は拾わない。
    expect(await sweep()).toMatchObject({ checked: 0 });
  });

  it('毎分の処理は、間隔を待って送らなかった店を上限に数えず、次の店へ送る', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    const later = EXPIRES + 3600;
    seedStop({ store: 'store-b', account: 'account-b', service: 'rocketnow', until: EXPIRES });
    for (let index = 0; index < 3; index += 1) {
      insertOp({ id: `b-${index}`, store: 'store-b', account: 'account-b', service: 'rocketnow', action: 'intake_resume', status: 'failed', reach: 'rejected', target: 2, until: EXPIRES, startedMs: 10 + index, completedMs: 10 + index, createdAt: later - 100 });
    }
    seedStop({ until: EXPIRES });
    insertAutoResume({ id: 'a-0', until: EXPIRES, status: 'failed', reach: 'rejected', createdAt: later - 70 });
    at(later);
    expect(await sweep(async () => true, 1)).toMatchObject({ checked: 2, attempted: 1 });
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('毎分の処理は、店ごとに時刻を取り直して渡す', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedStop({ until: EXPIRES });
    seedStop({ store: 'store-b', account: 'account-b', service: 'rocketnow', until: EXPIRES });
    at(EXPIRES);
    const times = [EXPIRES, EXPIRES + 5, EXPIRES + 70];
    await sweepIntakeSync(env, async () => true, { clock: () => times.shift() ?? EXPIRES + 70 });
    const rows = testDb.raw.prepare(`SELECT created_at FROM rt_delivery_dispatches WHERE action = 'intake_resume' ORDER BY rowid`).all();
    expect(rows).toEqual([{ created_at: EXPIRES + 5 }, { created_at: EXPIRES + 70 }]);
  });

  it('前の店の送信に時間がかかっても、次の店は今の時刻で送り始める（落ちた送信と取り違えない）', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedStop({ until: EXPIRES });
    seedStop({ store: 'store-b', account: 'account-b', service: 'rocketnow', until: EXPIRES });
    io.replies = [async () => { at(EXPIRES + 70); throw new DOMException('timeout', 'TimeoutError'); }];
    at(EXPIRES);
    await sweep();
    const rows = testDb.raw.prepare(`SELECT store_id, created_at, reach FROM rt_delivery_dispatches WHERE action = 'intake_resume' ORDER BY rowid`).all() as Array<{ store_id: string; created_at: number; reach: string }>;
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ created_at: EXPIRES + 70, reach: 'delivered' });
  });

  it('毎分の処理は、送った店が後ろの候補にまた出ても、1回の処理で同じ店を2度見ない', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedStop({ until: EXPIRES });
    seedStop({ store: 'store-b', account: 'account-b', service: 'rocketnow', until: EXPIRES });
    // 断られると停止のまま候補に残り、待ちの時刻だけが進んで後ろのページにまた出る。
    io.replies = [refused, refused];
    at(EXPIRES);
    expect(await sweepIntakeSync(env, async () => true, { pageSize: 1 })).toEqual({ checked: 2, attempted: 2, failed: 0 });
    expect(sent).toHaveLength(2);
  });

  it('対象外の店が多くても、使っている店の期限の過ぎた停止を拾う', async () => {
    for (let index = 0; index < 500; index++) {
      addStoreWithTenant(`off-${index}`, `account-off-${index}`, false);
      // 同じ接続を使う店があると自動では送らないので、対象外の店は別のサービスに置く。
      seedState({ store: `off-${index}`, account: `account-off-${index}`, service: 'rocketnow', status: 'stopped', until: EXPIRES, version: 1 });
    }
    seedStop({ until: EXPIRES });
    insertAutoResume({ id: 'already-tried', until: EXPIRES, status: 'failed', reach: 'rejected', createdAt: EXPIRES - 600 });
    at(EXPIRES);
    for (let round = 0; round < 3; round++) await sweep(async account => account === 'account-2');
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('止めた・保管したアカウント、止めた統括には毎分の処理から送らない', async () => {
    const { restaurantDeliveryAllowedForAccount } = await import('../services/tenant-features.js');
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-2')).toBe(true);
    testDb.raw.prepare(`UPDATE line_accounts SET archived_at = ? WHERE id = 'account-2'`).run(NOW_SEC);
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-2')).toBe(false);
    testDb.raw.prepare(`UPDATE line_accounts SET archived_at = NULL, is_active = 0 WHERE id = 'account-2'`).run();
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-2')).toBe(false);
    // 既定の統括は止められないので、別の統括の店で確かめる。
    addStoreWithTenant('store-c', 'account-c', true);
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-c')).toBe(true);
    testDb.raw.prepare(`UPDATE tenants SET status = 'suspended' WHERE id = 'tenant-store-c'`).run();
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-c')).toBe(false);
  });

  it('時間の上限を使い切ったら、残りは次の回に回す（送らない）', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    expect(await sweepIntakeSync(env, async () => true, { budgetMs: 0 })).toMatchObject({ attempted: 0 });
    expect(sent).toHaveLength(1);
    expect(await sweepIntakeSync(env, async () => true)).toMatchObject({ attempted: 1 });
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });
});

describe('記録の列より前の行（DB の更新の前に書かれた行）', () => {
  function insertLegacy(id: string, status: string, createdAt: number) {
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at)
      VALUES (?, 'account-2', 'store-shibuya', 'demaecan', 'intake_stop', 'service', 'demaecan', ?, 0, ?, ?, ?)`)
      .run(id, status, createdAt, createdAt, createdAt);
  }

  it('前からの送信中・失敗の行は、当てた後に送り直さない（一斉の送り直しは起きない）', async () => {
    testDb.raw.prepare(`INSERT INTO rt_delivery_service_states (account_id, store_id, service, intake_status, version, created_at, updated_at)
      VALUES ('account-2', 'store-shibuya', 'demaecan', 'open', 3, 1, 1)`).run();
    insertLegacy('legacy-pending', 'pending', NOW_SEC - 3600);
    insertLegacy('legacy-failed', 'retryable_failed', NOW_SEC - 7200);
    const listed = await list();
    expect(syncOf(listed, 'demaecan')).toBe('confirmed');
    expect(await sweepIntakeSync(env, async () => true)).toEqual({ checked: 0, attempted: 0, failed: 0 });
    expect(sent).toHaveLength(0);
    expect(testDb.raw.prepare(`SELECT id, status, target_version FROM rt_delivery_dispatches ORDER BY id`).all()).toEqual([
      { id: 'legacy-failed', status: 'retryable_failed', target_version: null },
      { id: 'legacy-pending', status: 'pending', target_version: null },
    ]);
  });

  it('DB の更新の途中（列がまだ無い）でも一覧は読め、当てた後も前からの行は書き換えない', async () => {
    testDb.raw.exec(`DROP INDEX rt_delivery_dispatches_intake_version`);
    for (const column of ['target_version', 'reach', 'sent_stop_until', 'started_at_ms', 'completed_at_ms']) {
      testDb.raw.exec(`ALTER TABLE rt_delivery_dispatches DROP COLUMN ${column}`);
    }
    for (const column of ['needs_check_since', 'needs_check_version', 'checked_through_version']) {
      testDb.raw.exec(`ALTER TABLE rt_delivery_service_states DROP COLUMN ${column}`);
    }
    testDb.raw.prepare(`INSERT INTO rt_delivery_service_states (account_id, store_id, service, intake_status, stop_until, version, created_at, updated_at)
      VALUES ('account-2', 'store-shibuya', 'demaecan', 'stopped', ?, 2, 1, 1)`).run(EXPIRES);
    insertLegacy('legacy-pending', 'pending', NOW_SEC - 10);
    const before = await list();
    expect(before.demaecan).toMatchObject({ intakeStatus: 'stopped' });
    expect(before.demaecan).not.toHaveProperty('sync');
    testDb.raw.exec(readFileSync(new URL('../../../../packages/db/migrations/844_delivery_intake_sync.sql', import.meta.url), 'utf8'));
    expect(testDb.raw.prepare(`SELECT target_version, reach, started_at_ms FROM rt_delivery_dispatches WHERE id = 'legacy-pending'`).get())
      .toEqual({ target_version: null, reach: null, started_at_ms: null });
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', version: 2, needs_check_since: null, checked_through_version: null });
    expect(() => testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET reach = 'maybe' WHERE id = 'legacy-pending'`).run()).toThrow(/CHECK/);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    expect(sent).toHaveLength(0);
  });
});

describe('前後の判断（DB の時刻）', () => {
  it('前の返事 < 次の送り始め の時だけ、前が先に終わったとする（同じ値は重なったとみなす）', async () => {
    seedState({ status: 'open', version: 2 });
    insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 1, until: NOW_SEC + 600, startedMs: 1000, completedMs: 2000 });
    insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 2001, completedMs: 3000 });
    expect(await viewAt(NOW_SEC)).toMatchObject({ sync: 'confirmed' });
    testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET started_at_ms = 2000 WHERE id = 'resume'`).run();
    expect(await viewAt(NOW_SEC)).toMatchObject({ sync: 'needs_check', checkReason: 'overlap' });
    // 両方の後に送り始めて届いた行があれば（状態もその版まで書けていれば）、重なりは片づいている。
    insertOp({ id: 'after', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 3, startedMs: 3001, completedMs: 3100 });
    testDb.raw.prepare(`UPDATE rt_delivery_service_states SET version = 3 WHERE service = 'demaecan'`).run();
    expect(await viewAt(NOW_SEC)).toMatchObject({ sync: 'confirmed' });
  });

  it('DB の時計が止まって全部同じミリ秒でも、書いた順で前後が決まり、送り直しは増えない', async () => {
    testDb.raw.close();
    const frozen = new Date('2026-10-09T03:00:00.000Z');
    setUp({ now: () => frozen });
    expect((await stop(['demaecan'])).status).toBe(200);
    expect((await resume(['demaecan'])).status).toBe(200);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    expect(sent).toHaveLength(2);
    const rows = testDb.raw.prepare(`SELECT started_at_ms, completed_at_ms FROM rt_delivery_dispatches ORDER BY rowid`).all() as Array<{ started_at_ms: number; completed_at_ms: number }>;
    expect(rows[0]!.started_at_ms).toBe(frozen.getTime());
    expect(rows[0]!.completed_at_ms).toBeGreaterThan(rows[0]!.started_at_ms);
    expect(rows[1]!.started_at_ms).toBeGreaterThan(rows[0]!.completed_at_ms);
  });

  it('断られた行が多くても、その前の重なりを見落とさない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 3 });
    insertOp({ id: 'late-resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 100, completedMs: 300 });
    insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 3, until: EXPIRES, startedMs: 200, completedMs: 250 });
    for (let index = 0; index < 300; index++) {
      insertOp({ id: `refused-${index}`, action: 'intake_stop', status: 'failed', reach: 'rejected', target: 3, until: EXPIRES, startedMs: 1000 + index * 2, completedMs: 1001 + index * 2 });
    }
    expect(await viewAt(NOW_SEC)).toMatchObject({ sync: 'needs_check', checkReason: 'overlap' });
    await sweep();
    expect(sent).toHaveLength(0);
  });

  it('手動の停止が相手で効いた後に時間切れで、その間に再開が200でも、自動では直さず「停止が届いたか分からない」', async () => {
    const late = appliesThenTimesOut('demaecan', 'stopped');
    io.replies = [late.reply];
    const stopping = stop(['demaecan']);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    at(NOW_SEC + 5);
    expect((await resume(['demaecan'])).status).toBe(200);
    late.release();
    await stopping;
    await sweep();
    expect(sent).toHaveLength(2);
    expect(remote.demaecan).toBe('stopped');
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
    expect((await list()).demaecan).toMatchObject({ sync: 'needs_check', checkReason: 'stop_unconfirmed' });
  });
});

describe('要確認の行と［確かめました］の範囲', () => {
  it('最初の停止（状態の行が無い）で送信者が落ちた後も、［確かめました］で消せる', async () => {
    insertOp({ id: 'first', action: 'intake_stop', status: 'pending', reach: null, target: 1, until: NOW_SEC + 1800, startedMs: 1000, createdAt: NOW_SEC - 120 });
    const seen = (await list()).demaecan as ListedService;
    expect(seen).toMatchObject({ version: 0, sync: 'needs_check', checkReason: 'stop_unconfirmed' });
    const response = await ackSeen('demaecan', seen);
    expect(response.status).toBe(200);
    expect(syncOf(await list(), 'demaecan')).not.toBe('needs_check');
  });

  it('画面が見た後に起きた時間切れまで確認済みにしない', async () => {
    seedNeedsCheck();
    const seen = (await list()).demaecan as ListedService;
    expect(seen.sync).toBe('needs_check');
    // 画面を開いた後に、停止の期限が来て自動の再開が時間切れになった。
    at(NOW_SEC + 3600);
    io.replies = [timeout];
    await list();
    const response = await ackSeen('demaecan', seen);
    expect(response.status).toBe(409);
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });

  it('別のサービスの履歴が多くても、要確認が確認済みに化けない', async () => {
    seedNeedsCheck();
    for (let index = 0; index < 320; index += 1) {
      insertOp({ id: `rocket-${index}`, service: 'rocketnow', action: 'intake_resume', status: 'failed', reach: 'rejected', target: 1, startedMs: 10_000 + index, completedMs: 10_000 + index });
    }
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });

  it('同じサービスの履歴が多くても、要確認は消えない（印も残る）', async () => {
    seedNeedsCheck();
    await list();
    for (let index = 0; index < 320; index += 1) {
      insertOp({ id: `old-${index}`, action: 'intake_stop', status: 'failed', reach: 'rejected', target: 1, until: NOW_SEC + 3600, startedMs: 10_000 + index, completedMs: 10_000 + index });
    }
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
    await sweep();
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
  });

  it('［確かめました］は押した店・サービスだけを確認済みにする', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedNeedsCheck();
    seedNeedsCheck('store-shibuya', 'account-2', 'rocketnow');
    seedNeedsCheck('store-b', 'account-b', 'demaecan');
    expect((await ackSeen('demaecan')).status).toBe(200);
    const others = testDb.raw.prepare(`SELECT store_id, service, checked_through_version FROM rt_delivery_service_states
      WHERE NOT (store_id = 'store-shibuya' AND service = 'demaecan') ORDER BY store_id, service`).all();
    expect(others).toEqual([
      { store_id: 'store-b', service: 'demaecan', checked_through_version: null },
      { store_id: 'store-shibuya', service: 'rocketnow', checked_through_version: null },
    ]);
  });

  it('読んだ後・書く前に送信が始まったら、［確かめました］は通さない', async () => {
    seedNeedsCheck();
    const seen = (await list()).demaecan as ListedService;
    const original = testDb.db.prepare.bind(testDb.db);
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('checked_through_version = version + 1')) {
        testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET status = 'pending', reach = NULL, created_at = ? WHERE id = 'store-shibuya-demaecan-stop'`).run(NOW_SEC);
      }
      return original(sql);
    });
    try {
      expect((await ackSeen('demaecan', seen)).status).toBe(409);
    } finally { spy.mockRestore(); }
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });

  it('［確かめました］は、見ていた版か印のどちらかが古ければ通さない（要確認のある時）', async () => {
    seedNeedsCheck();
    const seen = (await list()).demaecan as ListedService & { checkMark: number };
    expect(seen).toMatchObject({ version: 2, sync: 'needs_check' });
    const oldVersion = await ack('demaecan', seen.version - 1, seen.checkMark);
    expect(await oldVersion.json()).toMatchObject({ code: 'STALE_INTAKE' });
    const oldMark = await ack('demaecan', seen.version, seen.checkMark - 1);
    expect(await oldMark.json()).toMatchObject({ code: 'STALE_INTAKE' });
    expect(state('demaecan')).toMatchObject({ version: 2, checked_through_version: null });
    expect((await ackSeen('demaecan', seen)).status).toBe(200);
  });

  it('［確かめました］は、要確認が無くても見ていた版か印が古ければ「読み直して」と返す', async () => {
    seedState({ status: 'open', version: 3 });
    const seen = (await list()).demaecan as ListedService & { checkMark: number };
    expect(seen.sync).not.toBe('needs_check');
    expect(await (await ack('demaecan', 2, seen.checkMark)).json()).toMatchObject({ code: 'STALE_INTAKE' });
    expect(await (await ack('demaecan', 3, seen.checkMark + 1)).json()).toMatchObject({ code: 'STALE_INTAKE' });
    expect(await (await ack('demaecan', 3, seen.checkMark)).json()).toMatchObject({ code: 'NOTHING_TO_CHECK' });
  });

  it('ローカルD1で停止の自動再開と別サービスの確認記録が通る', async () => {
    const runtime = new Miniflare({
      modules: true,
      compatibilityDate: '2024-12-01',
      script: 'export default { fetch() { return new Response("local") } }',
      d1Databases: ['DB'],
    });
    try {
      seedStop({ until: EXPIRES });
      seedNeedsCheck('store-shibuya', 'account-2', 'rocketnow');
      const d1 = await runtime.getD1Database('DB');
      const tables = testDb.raw.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name IN ('rt_delivery_service_states','rt_delivery_dispatches')").all() as Array<{ sql: string }>;
      await d1.batch(tables.map(({ sql }) => d1.prepare(sql)));
      for (const table of ['rt_delivery_service_states', 'rt_delivery_dispatches']) {
        const records = testDb.raw.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
        await d1.batch(records.map(row => {
          const cols = Object.keys(row);
          return d1.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...cols.map(col => row[col]));
        }));
      }
      const localEnv = { ...env, DB: d1 as unknown as D1Database };
      at(EXPIRES);
      expect(await sweepIntakeSync(localEnv, async () => true)).toMatchObject({ attempted: 1, failed: 0 });
      const { confirmIntakeChecked } = await import('../services/restaurant-delivery-intake-sync.js');
      const views = await intakeViews(localEnv, 'store-shibuya', ['demaecan', 'rocketnow'], EXPIRES);
      expect(views.get('demaecan')).toMatchObject({ sync: 'confirmed', version: 2 });
      const rocketnow = views.get('rocketnow')!;
      expect(rocketnow).toMatchObject({ sync: 'needs_check', checkReason: 'resume_unconfirmed' });
      expect(await confirmIntakeChecked(localEnv, SHIBUYA, 'rocketnow', rocketnow, EXPIRES)).toEqual({ kind: 'confirmed', version: 3 });
    } finally {
      await runtime.dispose();
    }
  }, 15_000);
});
