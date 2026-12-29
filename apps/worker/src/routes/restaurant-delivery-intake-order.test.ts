/**
 * 同じ店×サービスへ自動と手動を一度に1つだけ送る決まりを、送信の順番の表で確かめる。
 * 自動の再開の 送信前（手動が送信中）・送信中・返事の後（受付中をまだ書いていない）・送る権利の期限の後 ×
 * 手で押した 停止・再開 × その結果（届いた・はっきり断られた・分からない）。
 */
import { describe, expect, it, vi } from 'vitest';
import { INTAKE_AUTO_GIVE_UP_SECONDS, INTAKE_SENDING_SECONDS, intakeViews, syncIntake } from '../services/restaurant-delivery-intake-sync.js';
import {
  at, env, EXPIRES, gated, insertAutoResume, io, ok, refused, remote, resume, seedStop, sent, state, stop, sweep, testDb, timeout,
  installIntakeHarness, type Reply,
} from './restaurant-delivery-intake-sync.harness.js';

installIntakeHarness();

const SHIBUYA = { id: 'store-shibuya', lineAccountId: 'account-2' };
type Press = 'stop' | 'resume';
type Result = 'ok' | 'refused' | 'unknown';
const PRESSES: Press[] = ['stop', 'resume'];
const RESULTS: Result[] = ['ok', 'refused', 'unknown'];
const REPLY: Record<Result, Reply> = { ok, refused, unknown: timeout };
const STATUS: Record<Result, number> = { ok: 200, refused: 503, unknown: 202 };
const CASES = PRESSES.flatMap((press) => RESULTS.map((result) => ({ press, result })));

const viewAt = async (time: number) => (await intakeViews(env, 'store-shibuya', ['demaecan'], time)).get('demaecan')!;
function pressAt(press: Press) {
  return press === 'stop' ? stop(['demaecan'], '60m') : resume(['demaecan']);
}
/** release まで返事を待たせ、その後 reply の返し方で返す。 */
function hold(reply: Reply): { reply: Reply; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { reply: async () => { await gate; return reply(); }, release };
}
/** 受付中の保存（届いた自動の再開の書き込み）を times 回だけ落とす。 */
function failAutoSave(times: number) {
  const prepare = testDb.db.prepare.bind(testDb.db);
  let left = times;
  const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
    if (left > 0 && sql.includes('a.target_version = rt_delivery_service_states.version + 1') && sql.startsWith('UPDATE')) {
      left -= 1;
      throw new Error('D1_ERROR: timeout');
    }
    return prepare(sql);
  });
  return () => spy.mockRestore();
}

describe('自動の送信前：手動が送信中の間は、自動は送る権利を取らない', () => {
  it.each(CASES)('手で押した$pressの結果が$result', async ({ press, result }) => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    const manual = hold(REPLY[result]);
    io.replies = [manual.reply];
    const pressing = pressAt(press);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect((await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES)).attempts).toBe(0);
    manual.release();
    expect((await pressing).status).toBe(STATUS[result]);
    at(EXPIRES + 1);
    await syncIntake(env, SHIBUYA, 'demaecan', EXPIRES + 1);
    const view = await viewAt(EXPIRES + 1);
    if (result === 'refused') {
      // 断られた手動の操作は状態を変えないので、期限の過ぎた停止に自動の再開を送る。
      expect(sent.map((entry) => entry.action)).toEqual([press, 'resume']);
      expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
      expect(view.sync).toBe('confirmed');
      return;
    }
    expect(sent).toHaveLength(1);
    expect(state('demaecan')).toMatchObject(press === 'stop' ? { intake_status: 'stopped', stop_until: EXPIRES + 3600, version: 2 } : { intake_status: 'open', version: 2 });
    expect(view.checkReason).toBe(result === 'ok' ? null : press === 'stop' ? 'stop_unconfirmed' : 'resume_unconfirmed');
  });
});

describe('自動の送信中：手で押しても相手へ送らずに断る（409）', () => {
  it.each(PRESSES)('%s を押した時', async (press) => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    const auto = gated();
    io.replies = [auto.reply];
    const syncing = syncIntake(env, SHIBUYA, 'demaecan', EXPIRES);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    at(EXPIRES + INTAKE_SENDING_SECONDS - 1);
    const pressed = await pressAt(press);
    expect(pressed.status).toBe(409);
    const body = await pressed.json() as { code: string; error?: string; message?: string; data?: Record<string, unknown> };
    expect(body.code).toBe('INTAKE_AUTO_SENDING');
    expect(body.data).toMatchObject({ autoSending: ['demaecan'], [press === 'stop' ? 'stopped' : 'resumed']: [], failed: [] });
    expect(JSON.stringify(body)).toContain('自動で［再開］を送っているところです');
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    auto.release();
    await syncing;
    expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
    // 送り終わった後は押せる。
    expect((await pressAt(press)).status).toBe(200);
    expect(sent.map((entry) => entry.action)).toEqual(['resume', press]);
  });
});

describe('自動の返事の後（受付中をまだ書いていない）：手で押すと先に受付中を書いてから送る', () => {
  it.each(CASES)('手で押した$pressの結果が$result', async ({ press, result }) => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    const restore = failAutoSave(1);
    try {
      await expect(syncIntake(env, SHIBUYA, 'demaecan', EXPIRES)).rejects.toThrow('D1_ERROR');
    } finally { restore(); }
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', version: 1 });
    at(EXPIRES + 1);
    io.replies = [REPLY[result]];
    expect((await pressAt(press)).status).toBe(STATUS[result]);
    expect(sent.map((entry) => entry.action)).toEqual(['resume', press]);
    if (result === 'refused') {
      expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
    } else {
      expect(state('demaecan')).toMatchObject(press === 'stop' ? { intake_status: 'stopped', stop_until: EXPIRES + 1 + 3600, version: 3 } : { intake_status: 'open', version: 3 });
    }
    const view = await viewAt(EXPIRES + 1);
    expect(view.checkReason).toBe(result !== 'unknown' ? null : press === 'stop' ? 'stop_unconfirmed' : 'resume_unconfirmed');
  });

  it('受付中が書けないままなら、手で押しても送らずに断る（409）', async () => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    const restore = failAutoSave(1);
    try {
      await expect(syncIntake(env, SHIBUYA, 'demaecan', EXPIRES)).rejects.toThrow('D1_ERROR');
    } finally { restore(); }
    // 手で押した時の受付中の書き込みも効かなかった時は、送る権利の文の条件で送らない。
    const prepare = testDb.db.prepare.bind(testDb.db);
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.startsWith('UPDATE rt_delivery_service_states') && sql.includes('a.target_version = rt_delivery_service_states.version + 1')) {
        return prepare('SELECT 1 WHERE ? IS NOT NULL AND ? IS NOT NULL AND ? IS NOT NULL AND ? IS NOT NULL AND ? IS NOT NULL');
      }
      return prepare(sql);
    });
    try {
      const pressed = await stop(['demaecan'], '60m');
      expect(pressed.status).toBe(409);
      expect(await pressed.json()).toMatchObject({ code: 'INTAKE_AUTO_SENDING' });
    } finally { spy.mockRestore(); }
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', version: 1 });
  });
});

describe('送る権利の期限の後：自動の送信は「分からない」とし、手で押した操作は通す', () => {
  it('権利の期限に1秒足りない時は断る', async () => {
    seedStop({ until: EXPIRES });
    insertAutoResume({ id: 'auto', until: EXPIRES, status: 'pending', reach: null, completedMs: null, createdAt: EXPIRES });
    at(EXPIRES + INTAKE_SENDING_SECONDS - 1);
    expect((await stop(['demaecan'], '60m')).status).toBe(409);
    expect(sent).toHaveLength(0);
  });

  it.each(CASES)('手で押した$pressの結果が$result', async ({ press, result }) => {
    seedStop({ until: EXPIRES });
    insertAutoResume({ id: 'auto', until: EXPIRES, status: 'pending', reach: null, completedMs: null, createdAt: EXPIRES });
    const now = EXPIRES + INTAKE_SENDING_SECONDS;
    at(now);
    io.replies = [REPLY[result]];
    expect((await pressAt(press)).status).toBe(STATUS[result]);
    expect(testDb.raw.prepare(`SELECT status, reach, error_code FROM rt_delivery_dispatches WHERE id = 'auto'`).get())
      .toEqual({ status: 'failed', reach: 'unknown', error_code: 'delivery_sender_lost' });
    await sweep();
    expect(sent).toHaveLength(1);
    const view = await viewAt(now);
    if (result === 'refused') {
      expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES, version: 1 });
      expect(view.checkReason).toBe('resume_unconfirmed');
      return;
    }
    expect(state('demaecan')).toMatchObject(press === 'stop' ? { intake_status: 'stopped', stop_until: now + 3600, version: 2 } : { intake_status: 'open', version: 2 });
    // 自動の再開が後から届いたかもしれないので、手で押した停止が届いても「確かめて」を残す。
    // 手で押した再開が届いた時は、それより前の分からない再開は片づく。
    const expected = press === 'stop' ? (result === 'ok' ? 'resume_unconfirmed' : 'stop_unconfirmed') : (result === 'ok' ? null : 'resume_unconfirmed');
    expect(view.checkReason).toBe(expected);
  });

  it('期限の後に手で止めた後で、生きていた自動の送信の200が届いても、受付中に書き換えない', async () => {
    seedStop({ until: EXPIRES });
    at(EXPIRES);
    const auto = gated();
    io.replies = [auto.reply];
    const syncing = syncIntake(env, SHIBUYA, 'demaecan', EXPIRES);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const now = EXPIRES + INTAKE_SENDING_SECONDS;
    at(now);
    io.replies = [ok];
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    auto.release();
    await syncing;
    expect(remote.demaecan).toBe('open');
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: now + 3600, version: 2 });
    expect((await viewAt(now)).checkReason).toBe('resume_unconfirmed');
  });
});

describe('自動の再開をやめる時', () => {
  it('停止の期限から2時間たったら、断られ続けていても自動の再開をやめて「確かめて」にする', async () => {
    seedStop({ until: EXPIRES });
    io.replies = [refused, refused, refused, refused, refused, refused, refused, refused, refused, refused];
    for (let later = 0; later < INTAKE_AUTO_GIVE_UP_SECONDS; later += 60) {
      at(EXPIRES + later);
      await sweep();
    }
    const before = sent.length;
    // 0・1・6・21分の後は15分おき（2時間まで）。
    expect(before).toBe(10);
    at(EXPIRES + INTAKE_AUTO_GIVE_UP_SECONDS);
    await sweep();
    expect(sent).toHaveLength(before);
    const view = await viewAt(EXPIRES + INTAKE_AUTO_GIVE_UP_SECONDS);
    expect(view).toMatchObject({ sync: 'needs_check', checkReason: 'auto_stopped', autoDue: false });
    expect(view.checkMessage).toContain('自動の再開をやめました');
    expect(view.checkMessage).not.toContain('［再開］');
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
  }, 30_000);

  it('2時間を過ぎてから初めて読んでも、自動の再開は送らない', async () => {
    seedStop({ until: EXPIRES });
    at(EXPIRES + INTAKE_AUTO_GIVE_UP_SECONDS);
    expect(await sweep()).toMatchObject({ checked: 1, attempted: 0 });
    expect(sent).toHaveLength(0);
    // やめた印を付けた後、1時間を過ぎた停止は毎分の候補に出さない。
    at(EXPIRES + INTAKE_AUTO_GIVE_UP_SECONDS + 3600);
    expect(await sweep()).toMatchObject({ checked: 0 });
  });
});
