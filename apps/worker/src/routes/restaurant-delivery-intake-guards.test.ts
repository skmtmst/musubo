/**
 * 受付の停止・再開の守りを1つずつ確かめる。
 * 複数のサービスを順に送る時の時刻、外へ出す前に止めた時の扱い、送る権利の照合、送っている途中とみなす長さ、断られた後の待ちの印と2時間の上限。
 */
import { describe, expect, it, vi } from 'vitest';
import { analyzeIntake, INTAKE_AUTO_GIVE_UP_SECONDS, intakeViews, syncIntake } from '../services/restaurant-delivery-intake-sync.js';
import {
  aroundClaim, at, env, EXPIRES, gated, insertOp, io, list, NOW_SEC, refused, seedState, seedStop, sent, stop, sweep, testDb,
  installIntakeHarness,
} from './restaurant-delivery-intake-sync.harness.js';

installIntakeHarness();

const SHIBUYA = { id: 'store-shibuya', lineAccountId: 'account-2' };
const resumeRows = (service: string) => testDb.raw.prepare(`SELECT status, reach, error_code FROM rt_delivery_dispatches
    WHERE store_id = 'store-shibuya' AND target_id = ? AND action = 'intake_resume' ORDER BY created_at`).all(service) as Array<{ status: string; reach: string | null; error_code: string | null }>;

describe('手で複数のサービスを順に送る時', () => {
  it('前のサービスの送信に時間がかかっても、後のサービスを送っている間は毎分の処理が自動の再開を送らない', async () => {
    seedStop({ service: 'rocketnow', until: EXPIRES });
    const pressedAt = EXPIRES - 10;
    at(pressedAt);
    const first = gated();
    const second = gated();
    io.replies = [first.reply, second.reply];
    const pressing = stop(['demaecan', 'rocketnow'], '30m');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    // 出前館の返事に11秒かかる（送信の時間切れは10秒）。
    at(pressedAt + 11);
    first.release();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    // ロケットナウの停止を送っている途中（押してから21秒）に毎分の処理が走る。
    at(pressedAt + 21);
    expect((await sweep()).attempted).toBe(0);
    second.release();
    expect((await pressing).status).toBe(200);
    expect(sent.map((entry) => `${entry.service}:${entry.action}`)).toEqual(['demaecan:stop', 'rocketnow:stop']);
    expect(resumeRows('rocketnow')).toEqual([]);
    const view = (await intakeViews(env, 'store-shibuya', ['rocketnow'], pressedAt + 21)).get('rocketnow')!;
    expect(view).toMatchObject({ sync: 'confirmed', needsCheck: false });
  });

  it('返すそろい具合は送り終えた時刻で読む（押した時刻のままだと、送っている間に過ぎた期限を見落とす）', async () => {
    seedStop({ service: 'rocketnow', until: EXPIRES });
    const pressedAt = EXPIRES - 10;
    at(pressedAt);
    const first = gated();
    // 出前館の停止（遅い）・毎分の処理のロケットナウの自動の再開（断られる）・ロケットナウの手動の停止（断られる）の順に届く。
    io.replies = [first.reply, refused, refused];
    const pressing = stop(['demaecan', 'rocketnow'], '30m');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    at(pressedAt + 21);
    expect((await sweep()).attempted).toBe(1);
    at(pressedAt + 25);
    first.release();
    const response = await pressing;
    expect(response.status).toBe(200);
    const body = await response.json() as { stopped: string[]; sync: Record<string, string> };
    expect(body.stopped).toEqual(['demaecan']);
    // ロケットナウは期限が過ぎ、断られた自動の再開を送り直すまで待っている。
    expect(body.sync.rocketnow).toBe('sending');
  });
});

describe('外へ出す前に止めた時（送信を止める設定など）', () => {
  const notSent = { status: 'failed', reach: 'not_sent', error_code: 'delivery_send_disabled' };
  it('期限の過ぎた停止への自動の再開は15分おきに送り直し、断られた回数に数えない。送信が戻れば受付中になる', async () => {
    seedStop({ until: EXPIRES });
    (env as unknown as Record<string, string>).RT_DELIVERY_SEND_ENABLED = 'false';
    for (const offset of [0, 60, 5 * 60, 15 * 60 - 1]) {
      at(EXPIRES + offset);
      await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES + offset);
    }
    expect(resumeRows('demaecan')).toEqual([notSent]);
    const view = (await intakeViews(env, 'store-shibuya', ['demaecan'], EXPIRES + 15 * 60 - 1)).get('demaecan')!;
    expect(view).toMatchObject({ sync: 'needs_check', checkReason: 'connection', autoDue: false, autoRetryAt: EXPIRES + 15 * 60 });
    expect(view.checkMessage).not.toContain('断られ');
    expect(view.checkMessage).toContain('つながりと送信の設定を確かめてください');
    at(EXPIRES + 15 * 60);
    await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES + 15 * 60);
    expect(resumeRows('demaecan')).toEqual([notSent, notSent]);
    (env as unknown as Record<string, string>).RT_DELIVERY_SEND_ENABLED = 'true';
    at(EXPIRES + 30 * 60);
    await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES + 30 * 60);
    expect(sent.map((entry) => `${entry.service}:${entry.action}`)).toEqual(['demaecan:resume']);
    expect((await list()).demaecan).toMatchObject({ intakeStatus: 'open', sync: 'confirmed' });
  });

  it('停止の期限から2時間で送り直しをやめ、「自動の再開をやめました」にする', async () => {
    seedStop({ until: EXPIRES });
    (env as unknown as Record<string, string>).RT_DELIVERY_SEND_ENABLED = 'false';
    for (let offset = 0; offset <= INTAKE_AUTO_GIVE_UP_SECONDS + 15 * 60; offset += 60) {
      at(EXPIRES + offset);
      await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES + offset);
    }
    // 期限・15分・30分…1時間45分の8回。2時間ちょうどにはもう送らない。
    expect(resumeRows('demaecan')).toHaveLength(8);
    const view = (await intakeViews(env, 'store-shibuya', ['demaecan'], EXPIRES + INTAKE_AUTO_GIVE_UP_SECONDS)).get('demaecan')!;
    expect(view).toMatchObject({ checkReason: 'auto_stopped', autoDue: false, autoRetryAt: null });
    expect(view.checkMessage).toContain('自動の再開をやめました');
  });
});

describe('自動の再開の送る権利', () => {
  it('台帳の行の数が読んだ時と同じでも、手動の送信中の行があれば権利を取らない', async () => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    const restore = aroundClaim({
      before: async () => {
        // 行の数を変えずに、手動の送信中の行だけを置く（数の照合では見分けられない形）。
        testDb.raw.prepare(`DELETE FROM rt_delivery_dispatches WHERE id = 'store-shibuya-demaecan-stop-1'`).run();
        insertOp({ id: 'manual-pending', action: 'intake_resume', status: 'pending', reach: null, target: 2, createdAt: EXPIRES, startedMs: 900000 });
      },
    });
    const result = await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES);
    restore();
    expect(result.attempts).toBe(0);
    expect(sent).toEqual([]);
  });
});

describe('送っている途中とみなす長さ（20秒）', () => {
  it('書いてから19秒の送信中の行は送信中のまま、20秒で送信者が落ちたとして「分からない」で閉じる', async () => {
    seedState({ status: 'open', version: 1 });
    insertOp({ id: 'manual-stop', action: 'intake_stop', status: 'pending', reach: null, target: 2, until: NOW_SEC + 3600, createdAt: NOW_SEC - 19, startedMs: 1000 });
    at(NOW_SEC);
    expect((await syncIntake(env, SHIBUYA, 'demaecan', NOW_SEC)).view.busy).toBe(true);
    expect(testDb.raw.prepare(`SELECT status FROM rt_delivery_dispatches WHERE id = 'manual-stop'`).get()).toEqual({ status: 'pending' });
    at(NOW_SEC + 1);
    const after = await syncIntake(env, SHIBUYA, 'demaecan', NOW_SEC + 1);
    expect(after.view.busy).toBe(false);
    expect(testDb.raw.prepare(`SELECT status, reach, error_code FROM rt_delivery_dispatches WHERE id = 'manual-stop'`).get())
      .toEqual({ status: 'failed', reach: 'unknown', error_code: 'delivery_sender_lost' });
  });
});

describe('断られた後の待ちの印', () => {
  it('429 で断られた後は次に送る時刻を一覧で返し、送り直して受付中になれば返さない', async () => {
    seedStop({ until: EXPIRES });
    io.replies = [refused];
    at(EXPIRES);
    await sweep();
    at(EXPIRES + 30);
    const waiting = (await list()).demaecan!;
    expect(waiting).toMatchObject({ sync: 'sending', autoRetryAt: new Date((EXPIRES + 60) * 1000).toISOString() });
    at(EXPIRES + 60);
    await sweep();
    const settled = (await list()).demaecan!;
    expect(settled).toMatchObject({ intakeStatus: 'open', sync: 'confirmed', autoRetryAt: null });
  });
});

describe('待ちの印と2時間の上限（判断だけ）', () => {
  const stopUntil = 1_000_000;
  const facts = (over: { refused?: number; lastAt?: number; busy?: boolean }) => ({
    state: { intake_status: 'stopped' as const, stop_until: stopUntil, version: 1, needs_check_since: null, checked_through_version: null },
    attempts: 2, shared: false, busy: over.busy ?? false, unknownStop: false, unknownResume: false, overlap: false, overlapMixed: false,
    versionedStop: true, resumeUnsupported: false, unsaved: { any: false, fresh: false, unknown: false }, sendingAction: null,
    auto: { refused: over.refused ?? 1, lastNotSent: false, deliveredVersion: null, unsure: false, connectionFailed: false, lastAt: over.lastAt ?? stopUntil },
  });
  it('次の送り直しが上限を過ぎる時は送り直す時刻を返さず、上限でやめる時刻を返す', () => {
    // 期限から1時間50分後に3回目を断られた。次は15分後（2時間5分）なので、上限（2時間）でやめる。
    const lastAt = stopUntil + 110 * 60;
    const view = analyzeIntake(facts({ refused: 3, lastAt }), lastAt + 60);
    expect(view).toMatchObject({ autoRetryAt: null, autoGiveUpAt: stopUntil + INTAKE_AUTO_GIVE_UP_SECONDS, autoDue: false });
    const before = analyzeIntake(facts({ refused: 3, lastAt: stopUntil + 100 * 60 }), stopUntil + 101 * 60);
    expect(before).toMatchObject({ autoRetryAt: stopUntil + 115 * 60, autoGiveUpAt: null });
  });
  it('送っている途中は待ちの時刻を返さない', () => {
    expect(analyzeIntake(facts({ busy: true }), stopUntil + 10)).toMatchObject({ autoRetryAt: null, autoGiveUpAt: null, sync: 'sending' });
  });
  it('送り直す時刻になったら待ちの時刻を返さず、送ってよいとする', () => {
    expect(analyzeIntake(facts({}), stopUntil + 59)).toMatchObject({ autoRetryAt: stopUntil + 60, autoDue: false });
    expect(analyzeIntake(facts({}), stopUntil + 60)).toMatchObject({ autoRetryAt: null, autoDue: true });
  });
});

describe('期限が同じ値の停止をもう一度受けた時', () => {
  it('前の停止への自動の再開の行を、今の停止の試みに数えない', async () => {
    seedStop({ until: EXPIRES });
    io.replies = [refused, refused, refused, refused];
    for (const offset of [0, 60, 360, 1260]) {
      at(EXPIRES + offset);
      await sweep();
    }
    expect((await list()).demaecan).toMatchObject({ checkReason: 'auto_refused' });
    // 同じ期限のまま版が進んだ停止（もう一度押した停止）。
    testDb.raw.prepare(`UPDATE rt_delivery_service_states SET version = 6 WHERE service = 'demaecan'`).run();
    insertOp({ id: 'stop-again', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 6, until: EXPIRES, startedMs: 9_000_000, completedMs: 9_000_001 });
    const view = (await intakeViews(env, 'store-shibuya', ['demaecan'], EXPIRES + 1261)).get('demaecan')!;
    expect(view).toMatchObject({ checkReason: null, autoDue: true });
  });
});
