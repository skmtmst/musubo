/**
 * 手で押した停止・再開の途中で、記録（DB）に失敗した時。
 * 1つのサービスの記録に失敗しても、残りのサービスと監査の記録は落とさない。外の結果と記録が食い違い得る時は「確かめて」にし、
 * 古い状態のまま自動の再開を送らない。断られた・外へ出していないと分かった操作は、記録に失敗しても状態に書かない。
 */
import { describe, expect, it, vi } from 'vitest';
import { ackSeen, at, env, EXPIRES, io, list, NOW_SEC, ok, refused, remote, resume, seedStop, sent, state, stop, sweep, testDb, timeout, installIntakeHarness } from './restaurant-delivery-intake-sync.harness.js';

installIntakeHarness();

/** 条件に合う最初の書き込み1回だけを、D1 の例外で落とす。 */
function failOnce(match: (sql: string, values: unknown[]) => boolean) {
  const prepare = testDb.db.prepare.bind(testDb.db);
  let fired = false;
  const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
    const stmt = prepare(sql);
    const bind = stmt.bind.bind(stmt);
    stmt.bind = (...values) => {
      const bound = bind(...values);
      const run = bound.run.bind(bound);
      bound.run = async <T = unknown>() => {
        if (!fired && match(sql, values)) {
          fired = true;
          throw new Error('D1_ERROR: simulated');
        }
        return run<T>();
      };
      return bound;
    };
    return stmt;
  });
  return () => spy.mockRestore();
}
const isStopStateWrite = (sql: string, values: unknown[]) => sql.includes('UPDATE rt_delivery_service_states') && sql.includes('stop_requested_by = ?') && values.includes('rocketnow');
const isStateWrite = (sql: string, values: unknown[]) => sql.includes('WHERE store_id = ? AND service = ? AND version = ?') && values.includes('rocketnow');
const isInsertState = (sql: string) => sql.includes('INSERT OR IGNORE INTO rt_delivery_service_states');
const isFinish = (sql: string) => sql.includes('UPDATE rt_delivery_dispatches') && sql.includes('attempts = attempts + 1');
const auditRows = () => testDb.raw.prepare(`SELECT action FROM audit_events WHERE action = 'restaurant.delivery.intake.stop'`).all();

describe('届いた後に状態を書けなかった時', () => {
  it('残りのサービスと監査は続け、そのサービスは「確かめて」。古い期限で自動の再開を送らず、押し直せば直る', async () => {
    seedStop({ service: 'rocketnow', until: EXPIRES });
    at(EXPIRES - 5);
    const restore = failOnce(isStopStateWrite);
    const response = await stop(['demaecan', 'rocketnow'], '30m');
    restore();
    expect(response.status).toBe(202);
    const body = await response.json() as { stopped: string[]; unsure: string[]; sync: Record<string, string> };
    expect(body).toMatchObject({ stopped: ['demaecan'], unsure: ['rocketnow'], sync: { rocketnow: 'needs_check' } });
    await vi.waitFor(() => expect(auditRows()).toHaveLength(1));
    // 相手には30分の停止が届いたが、記録は前の停止（期限 EXPIRES）のまま。
    expect(remote.rocketnow).toBe('stopped');
    expect(state('rocketnow')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES, version: 1 });
    expect((await list()).rocketnow).toMatchObject({ sync: 'sending' });
    at(EXPIRES + 60);
    expect((await sweep()).attempted).toBe(0);
    expect(sent.filter((entry) => entry.action === 'resume')).toEqual([]);
    const listed = (await list()).rocketnow!;
    expect(listed).toMatchObject({ sync: 'needs_check', checkReason: 'unrecorded' });
    expect(listed.checkMessage).not.toContain('［');
    // 確かめただけでは記録が古いままなので断り、押し直してもらう。
    const ack = await ackSeen('rocketnow');
    expect(ack.status).toBe(409);
    expect(await ack.json()).toMatchObject({ code: 'INTAKE_REDO' });
    expect((await stop(['rocketnow'], '30m')).status).toBe(200);
    expect((await list()).rocketnow).toMatchObject({ intakeStatus: 'stopped', sync: 'confirmed', checkReason: null });
  });

  it('毎分の処理も、届いて書けていない操作に要確認の印を付ける', async () => {
    seedStop({ service: 'rocketnow', until: EXPIRES + 3600 });
    at(EXPIRES - 5);
    const restore = failOnce(isStopStateWrite);
    expect((await stop(['rocketnow'], '30m')).status).toBe(202);
    restore();
    at(EXPIRES + 30);
    await sweep();
    expect(state('rocketnow')?.needs_check_since).toBe(EXPIRES + 30);
  });

  it('手動の停止が時間切れ（結果が分からない）かつ状態を書けなかった時も、古い期限で自動の再開を送らない', async () => {
    seedStop({ service: 'rocketnow', until: EXPIRES });
    at(EXPIRES - 5);
    io.replies = [timeout];
    const restore = failOnce(isStateWrite);
    const response = await stop(['rocketnow'], '30m');
    restore();
    expect(response.status).toBe(202);
    expect(state('rocketnow')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES, version: 1 });
    io.replies = [ok];
    at(EXPIRES + 60);
    expect((await sweep()).attempted).toBe(0);
    expect(sent.filter((entry) => entry.action === 'resume')).toEqual([]);
    expect((await list()).rocketnow).toMatchObject({ sync: 'needs_check', checkReason: 'stop_unconfirmed' });
  });

  it('期限の過ぎた停止への手動の再開が時間切れ（結果が分からない）かつ状態を書けなかった時も、自動の再開を重ねて送らない', async () => {
    seedStop({ service: 'rocketnow', until: EXPIRES });
    at(EXPIRES + 10);
    io.replies = [timeout];
    const restore = failOnce(isStateWrite);
    const response = await resume(['rocketnow']);
    restore();
    expect(response.status).toBe(202);
    expect(state('rocketnow')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES, version: 1 });
    io.replies = [ok];
    at(EXPIRES + 60);
    expect((await sweep()).attempted).toBe(0);
    expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(1);
    expect((await list()).rocketnow).toMatchObject({ sync: 'needs_check', checkReason: 'resume_unconfirmed' });
  });

  it('受付中への停止で状態を書けなかった直後は確認中として停止の向きを返し、停止中への再開では再開の向きを返す', async () => {
    at(NOW_SEC);
    const restoreStop = failOnce(isInsertState);
    expect((await stop(['demaecan'], '30m')).status).toBe(202);
    restoreStop();
    expect((await list()).demaecan).toMatchObject({ intakeStatus: 'open', sync: 'sending', syncDirection: 'stop' });

    seedStop({ service: 'rocketnow', until: EXPIRES });
    at(NOW_SEC + 5);
    const restoreResume = failOnce(isStateWrite);
    expect((await resume(['rocketnow'])).status).toBe(202);
    restoreResume();
    expect((await list()).rocketnow).toMatchObject({ intakeStatus: 'stopped', sync: 'sending', syncDirection: 'resume' });
  });
});

describe('返事を記録できなかった時', () => {
  it.each([
    { name: '断られた（429）', setup: () => { io.replies = [refused]; } },
    { name: '外へ出していない（送信を止める設定）', setup: () => { (env as unknown as Record<string, string>).RT_DELIVERY_SEND_ENABLED = 'false'; } },
  ])('$name と分かっている時は、状態を停止中にしない', async ({ setup }) => {
    at(EXPIRES - 5);
    setup();
    const restore = failOnce(isFinish);
    const response = await stop(['demaecan'], '30m');
    restore();
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(remote.demaecan).toBe('open');
    expect(state('demaecan')).toBeUndefined();
  });

  it('届いた時は、記録できなくても状態をその操作にし、届いたか分からないとして返す', async () => {
    at(EXPIRES - 5);
    const restore = failOnce(isFinish);
    const response = await stop(['demaecan'], '30m');
    restore();
    expect(response.status).toBe(202);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
  });
});
