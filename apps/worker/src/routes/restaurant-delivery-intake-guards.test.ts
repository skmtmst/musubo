/**
 * 受付の停止・再開の守りを1つずつ確かめる。
 * 複数のサービスを順に送る時の時刻、外へ出す前に止めた時の扱い、送る権利の照合、送っている途中とみなす長さ、断られた後の待ちの印。
 */
import { describe, expect, it, vi } from 'vitest';
import { intakeViews, syncIntake } from '../services/restaurant-delivery-intake-sync.js';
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
});

describe('外へ出す前に止めた時（送信を止める設定など）', () => {
  it('期限の過ぎた停止への自動の再開は1回だけ試し、断られた回数に数えず送り直さない。文は「断られた」と言わない', async () => {
    seedStop({ until: EXPIRES });
    (env as unknown as Record<string, string>).RT_DELIVERY_SEND_ENABLED = 'false';
    for (const offset of [0, 60, 5 * 60, 15 * 60, 30 * 60]) {
      at(EXPIRES + offset);
      await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES + offset);
    }
    expect(resumeRows('demaecan')).toEqual([{ status: 'failed', reach: 'not_sent', error_code: 'delivery_send_disabled' }]);
    const view = (await intakeViews(env, 'store-shibuya', ['demaecan'], EXPIRES + 30 * 60)).get('demaecan')!;
    expect(view).toMatchObject({ sync: 'needs_check', checkReason: 'connection', autoDue: false, autoRetryAt: null });
    expect(view.checkMessage).not.toContain('断られ');
    expect(view.checkMessage).toContain('送れませんでした');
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
