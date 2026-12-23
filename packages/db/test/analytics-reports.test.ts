import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  beginAnalyticsReportRun,
  canResendOneTimeAnalyticsReport,
  claimDueAnalyticsReportSchedules,
  createAnalyticsReportSchedule,
  finishAnalyticsReportRun,
  getAnalyticsReportRun,
  getAnalyticsReportRuns,
  getAnalyticsReportSchedule,
  getAnalyticsReportScheduleIncludingArchived,
  getAnalyticsReportSchedules,
  getRecentOneTimeAnalyticsReportRuns,
  reclaimStaleAnalyticsReportRuns,
  requeueOneTimeAnalyticsReportSchedule,
  setAnalyticsReportScheduleStatus,
  updateAnalyticsReportSchedule,
} from '../src/analytics-reports.js';
import { asD1 } from './d1-test-helper.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('定期レポート', () => {
  let sqlite: Database.Database;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(join(ROOT, 'bootstrap.sql'), 'utf8'));
    sqlite.exec(`
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, timezone)
      VALUES ('account-a','ca','A','ta','sa','Asia/Tokyo'), ('account-b','cb','B','tb','sb','Asia/Tokyo');
    `);
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it('LINEアカウントごとに設定を保存し、別アカウントへ漏らさない', async () => {
    const created = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '週次まとめ', sections: ['friends', 'routes'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'staff', staffId: 'staff-a', label: '担当A' }],
      channels: ['dashboard'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z',
    });
    expect(created).toMatchObject({ name: '週次まとめ', isOneTime: false, sections: ['friends', 'routes'] });
    expect(await getAnalyticsReportSchedules(db, 'account-a')).toHaveLength(1);
    expect(await getAnalyticsReportSchedules(db, 'account-b')).toEqual([]);
  });

  it('同じ予定時刻を二重実行せず、完了した分析結果を不変にする', async () => {
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '1回送信', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'report@example.com', label: 'report@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z', isOneTime: true,
    });
    const run = {
      scheduleId: schedule.id, lineAccountId: 'account-a', scheduledFor: schedule.nextRunAt,
      periodFrom: '2026-08-31', periodTo: '2026-09-06', timeZone: 'Asia/Tokyo',
      dataCutoffAt: '2026-09-07T00:00:00.000Z',
    };
    const id = await beginAnalyticsReportRun(db, run);
    expect(id).toBeTruthy();
    expect(await beginAnalyticsReportRun(db, run)).toBeNull();
    await finishAnalyticsReportRun(db, {
      id: id!, state: 'available', result: { friends: { added: 12 } },
      deliveryResults: [{ channel: 'email', status: 'sent' }],
      completedAt: '2026-09-07T00:01:00.000Z',
    });
    expect(() => sqlite.prepare(
      `UPDATE analytics_report_runs SET result_json = '{}' WHERE id = ?`,
    ).run(id)).toThrow('analytics_report_snapshot_immutable');
  });

  it('読み取った版と違う版への上書きは conflict になり、内容は守られる', async () => {
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '週次まとめ', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z',
    });
    const first = await updateAnalyticsReportSchedule(db, {
      id: schedule.id, lineAccountId: 'account-a', expectedUpdatedAt: schedule.updatedAt,
      name: '月曜のまとめ', sections: ['friends'], savedAnalysisIds: [],
      cadence: 'weekly', weekday: 1, monthDay: null, sendTime: '10:00',
      timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [],
      nextRunAt: '2026-09-07T01:00:00.000Z', now: '2026-09-06T01:00:00.000Z',
    });
    expect(first).toBe('updated');
    // 古い版を持ったままの2回目の保存は弾く
    const stale = await updateAnalyticsReportSchedule(db, {
      id: schedule.id, lineAccountId: 'account-a', expectedUpdatedAt: schedule.updatedAt,
      name: '上書きされるはずの名前', sections: ['usage'], savedAnalysisIds: [],
      cadence: 'weekly', weekday: 2, monthDay: null, sendTime: '11:00',
      timeZone: 'Asia/Tokyo', periodDays: 30,
      recipients: [{ kind: 'email', email: 'b@example.com', label: 'b@example.com' }],
      channels: ['email'], alertRules: [],
      nextRunAt: '2026-09-08T02:00:00.000Z', now: '2026-09-06T02:00:00.000Z',
    });
    expect(stale).toBe('conflict');
    const saved = await getAnalyticsReportSchedule(db, schedule.id, 'account-a');
    expect(saved?.name).toBe('月曜のまとめ');
    expect(saved?.sendTime).toBe('10:00');
    // 別アカウントの同名IDへは触れない
    expect(await updateAnalyticsReportSchedule(db, {
      id: schedule.id, lineAccountId: 'account-b', expectedUpdatedAt: saved!.updatedAt,
      name: 'x', sections: ['friends'], savedAnalysisIds: [], cadence: 'weekly',
      weekday: 1, monthDay: null, sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [], channels: ['dashboard'], alertRules: [],
      nextRunAt: '2026-09-07T00:00:00.000Z', now: '2026-09-06T03:00:00.000Z',
    })).toBe('missing');
  });

  it('止める・また送る・しまうを版つきで遷移し、再開は次回予定を未来へ置き直す', async () => {
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '週次まとめ', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z',
    });
    const paused = await setAnalyticsReportScheduleStatus(db, {
      id: schedule.id, lineAccountId: 'account-a', status: 'paused',
      expectedUpdatedAt: schedule.updatedAt, now: '2026-09-06T01:00:00.000Z',
    });
    expect(paused).toBe('updated');
    // 止めている間はcronの対象に入らない
    expect(await claimDueAnalyticsReportSchedules(db, '2027-01-01T00:00:00.000Z')).toHaveLength(0);

    // 古い版での再開は弾く
    expect(await setAnalyticsReportScheduleStatus(db, {
      id: schedule.id, lineAccountId: 'account-a', status: 'active',
      expectedUpdatedAt: schedule.updatedAt, now: '2026-09-06T02:00:00.000Z',
    })).toBe('conflict');

    const current = await getAnalyticsReportSchedule(db, schedule.id, 'account-a');
    // 再開: 止まっていた間の回は送り直さず、未来の次回だけを予約する
    expect(await setAnalyticsReportScheduleStatus(db, {
      id: schedule.id, lineAccountId: 'account-a', status: 'active',
      expectedUpdatedAt: current!.updatedAt, nextRunAt: '2026-09-14T00:00:00.000Z',
      now: '2026-09-06T03:00:00.000Z',
    })).toBe('updated');
    const resumed = await getAnalyticsReportSchedule(db, schedule.id, 'account-a');
    expect(resumed?.status).toBe('active');
    expect(resumed?.nextRunAt).toBe('2026-09-14T00:00:00.000Z');

    // しまうと一覧と詳細から消える
    expect(await setAnalyticsReportScheduleStatus(db, {
      id: schedule.id, lineAccountId: 'account-a', status: 'archived',
      expectedUpdatedAt: resumed!.updatedAt, now: '2026-09-06T04:00:00.000Z',
    })).toBe('updated');
    expect(await getAnalyticsReportSchedule(db, schedule.id, 'account-a')).toBeNull();
    expect(await getAnalyticsReportSchedules(db, 'account-a')).toEqual([]);
    // しまった後の操作は missing
    expect(await setAnalyticsReportScheduleStatus(db, {
      id: schedule.id, lineAccountId: 'account-a', status: 'active',
      expectedUpdatedAt: resumed!.updatedAt, now: '2026-09-06T05:00:00.000Z',
    })).toBe('missing');
  });

  it('別アカウントからは状態変更も更新も触れない', async () => {
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '週次まとめ', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z',
    });
    expect(await getAnalyticsReportSchedule(db, schedule.id, 'account-b')).toBeNull();
    expect(await setAnalyticsReportScheduleStatus(db, {
      id: schedule.id, lineAccountId: 'account-b', status: 'paused',
      expectedUpdatedAt: schedule.updatedAt, now: '2026-09-06T01:00:00.000Z',
    })).toBe('missing');
    // 実際には何も変わっていない
    const untouched = await getAnalyticsReportSchedule(db, schedule.id, 'account-a');
    expect(untouched?.status).toBe('active');
  });

  it('R450: 同じ予定時刻の完了済み記録を引ける（次回予定の補修に使う）', async () => {
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '週次まとめ', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z',
    });
    const run = {
      scheduleId: schedule.id, lineAccountId: 'account-a', scheduledFor: schedule.nextRunAt,
      periodFrom: '2026-08-31', periodTo: '2026-09-06', timeZone: 'Asia/Tokyo',
      dataCutoffAt: '2026-09-07T00:00:00.000Z',
    };
    const id = await beginAnalyticsReportRun(db, run);
    await finishAnalyticsReportRun(db, {
      id: id!, state: 'available', result: { ok: true },
      deliveryResults: [{ channel: 'email', status: 'sent' }],
      completedAt: '2026-09-07T00:01:00.000Z',
    });
    // 二重実行はしない（begin は null）
    expect(await beginAnalyticsReportRun(db, run)).toBeNull();
    // 完了済みと分かるので、送り直さず予定だけ直せる
    const found = await getAnalyticsReportRun(db, { scheduleId: schedule.id, scheduledFor: schedule.nextRunAt });
    expect(found?.state).toBe('available');
    expect(found?.deliveryResults).toEqual([{ channel: 'email', status: 'sent' }]);
    expect(await getAnalyticsReportRun(db, { scheduleId: schedule.id, scheduledFor: '2026-01-01T00:00:00.000Z' })).toBeNull();
  });

  it('R450: 取り残された実行中だけを中断として回収し、開始直後は触らない', async () => {
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '週次まとめ', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z',
    });
    const run = {
      scheduleId: schedule.id, lineAccountId: 'account-a', scheduledFor: schedule.nextRunAt,
      periodFrom: '2026-08-31', periodTo: '2026-09-06', timeZone: 'Asia/Tokyo',
      dataCutoffAt: '2026-09-07T00:00:00.000Z',
    };
    const id = await beginAnalyticsReportRun(db, run);
    // 開始直後の running は正常な同時実行かもしれないので回収しない
    expect(await reclaimStaleAnalyticsReportRuns(db, '2026-09-07T00:00:00.000Z')).toBe(0);
    expect((await getAnalyticsReportRun(db, { scheduleId: schedule.id, scheduledFor: schedule.nextRunAt }))?.state).toBe('running');
    // 2週間後の実行では取り残しとみなして回収する
    expect(await reclaimStaleAnalyticsReportRuns(db, '2026-09-21T00:00:00.000Z')).toBe(1);
    const reclaimed = await getAnalyticsReportRun(db, { scheduleId: schedule.id, scheduledFor: schedule.nextRunAt });
    expect(reclaimed?.state).toBe('failed');
    expect(reclaimed?.errorCode).toBe('worker_interrupted');
    expect(id).toBeTruthy();
  });

  it('R454: しまった1回送信の履歴も依頼IDで引ける', async () => {
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '1回送信', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z', isOneTime: true,
    });
    const id = await beginAnalyticsReportRun(db, {
      scheduleId: schedule.id, lineAccountId: 'account-a', scheduledFor: schedule.nextRunAt,
      periodFrom: '2026-08-31', periodTo: '2026-09-06', timeZone: 'Asia/Tokyo',
      dataCutoffAt: '2026-09-07T00:00:00.000Z',
    });
    await finishAnalyticsReportRun(db, {
      id: id!, state: 'failed', result: {},
      deliveryResults: [{ channel: 'email', recipient: 'a@example.com', status: 'failed', reason: 'synthetic_mail_failed' }],
      errorCode: 'synthetic_mail_failed', completedAt: '2026-09-07T00:01:00.000Z',
    });
    const runs = await getAnalyticsReportRuns(db, { scheduleId: schedule.id, lineAccountId: 'account-a' });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: 'failed', errorCode: 'synthetic_mail_failed' });
    expect(runs[0].deliveryResults).toEqual([
      { channel: 'email', recipient: 'a@example.com', status: 'failed', reason: 'synthetic_mail_failed' },
    ]);
    // 別アカウントからは見えない
    expect(await getAnalyticsReportRuns(db, { scheduleId: schedule.id, lineAccountId: 'account-b' })).toEqual([]);
  });

  it('R454: しまった1回送信も依頼IDで引けて、送り直し待ちに戻せる', async () => {
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '1回送信', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z', isOneTime: true,
    });
    await setAnalyticsReportScheduleStatus(db, {
      id: schedule.id, lineAccountId: 'account-a', status: 'archived',
      expectedUpdatedAt: schedule.updatedAt, now: '2026-09-07T01:00:00.000Z',
    });
    // 一覧・詳細からは消えるが、依頼IDでは引ける
    expect(await getAnalyticsReportSchedule(db, schedule.id, 'account-a')).toBeNull();
    const archived = await getAnalyticsReportScheduleIncludingArchived(db, schedule.id, 'account-a');
    expect(archived?.status).toBe('archived');
    expect(await getAnalyticsReportScheduleIncludingArchived(db, schedule.id, 'account-b')).toBeNull();
    // 送り直し待ちに戻せる
    const runId = await beginAnalyticsReportRun(db, {
      scheduleId: schedule.id, lineAccountId: 'account-a', scheduledFor: '2026-09-07T00:00:00.000Z',
      periodFrom: '2026-08-31', periodTo: '2026-09-06', timeZone: 'Asia/Tokyo', dataCutoffAt: '2026-09-07T00:00:00.000Z',
    });
    await finishAnalyticsReportRun(db, {
      id: runId!, state: 'partial', result: {}, completedAt: '2026-09-07T00:01:00.000Z',
      deliveryResults: [{ channel: 'email', recipient: 'a@example.com', status: 'failed', retryable: true }],
    });
    expect(await requeueOneTimeAnalyticsReportSchedule(db, {
      id: schedule.id, lineAccountId: 'account-a', now: '2026-09-08T00:00:00.000Z',
      expectedUpdatedAt: '2026-09-07T01:00:00.000Z', latestRunId: runId!,
    })).toBe('requeued');
    const requeued = await getAnalyticsReportSchedule(db, schedule.id, 'account-a');
    expect(requeued?.status).toBe('active');
    expect(requeued?.nextRunAt).toBe('2026-09-08T00:00:00.000Z');
    // 定期レポートや別アカウントは対象外
    expect(await requeueOneTimeAnalyticsReportSchedule(db, {
      id: schedule.id, lineAccountId: 'account-b', now: '2026-09-08T00:00:00.000Z',
      expectedUpdatedAt: '2026-09-07T01:00:00.000Z', latestRunId: runId!,
    })).toBe('missing');
  });

  describe('送り直しへ戻す条件は、更新の文の中で確かめる', () => {
    const ARCHIVED_AT = '2026-09-08T01:00:00.000Z';
    const insertRun = (id: string, day: string, state: string, errorCode: string | null, status: string, retryable = status === 'failed') => sqlite.prepare(
      `INSERT INTO analytics_report_runs (id, schedule_id, line_account_id, scheduled_for, period_from, period_to,
         time_zone, data_cutoff_at, state, result_json, delivery_results_json, error_code, started_at)
       VALUES (?, 'once', 'account-a', ?, '2026-09-01', '2026-09-07', 'Asia/Tokyo', ?, ?, '{}', ?, ?, ?)`,
    ).run(id, day, day, state, JSON.stringify([{ channel: 'email', recipient: 'a@example.com', status, ...(retryable ? { retryable } : {}) }]), errorCode, day);
    const requeue = (over: { expectedUpdatedAt?: string; latestRunId?: string } = {}) => requeueOneTimeAnalyticsReportSchedule(db, {
      id: 'once', lineAccountId: 'account-a', expectedUpdatedAt: ARCHIVED_AT, latestRunId: 'latest',
      now: '2026-09-09T00:00:00.000Z', ...over,
    });
    beforeEach(async () => {
      await createAnalyticsReportSchedule(db, {
        id: 'once', lineAccountId: 'account-a', name: '1回送信', sections: ['friends'],
        savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
        sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
        recipients: [{ kind: 'email', email: 'a@example.com', label: 'a' }],
        channels: ['email'], alertRules: [], nextRunAt: '2026-09-08T00:00:00.000Z',
        createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z', isOneTime: true,
      });
      sqlite.prepare("UPDATE analytics_report_schedules SET status = 'archived', updated_at = ? WHERE id = 'once'").run(ARCHIVED_AT);
      insertRun('latest', '2026-09-08T00:00:00.000Z', 'failed', null, 'failed');
    });

    const canResend = () => canResendOneTimeAnalyticsReport(db, { id: 'once', lineAccountId: 'account-a' });
    const refused = async () => {
      expect(await canResend()).toBe(false);
      expect(await requeue()).toBe('missing');
    };

    it('全部の回で届いていないと確かめられていれば戻す', async () => {
      insertRun('older', '2026-09-07T00:00:00.000Z', 'failed', 'report_build_failed', 'failed');
      insertRun('oldest', '2026-09-06T00:00:00.000Z', 'available', null, 'skipped');
      expect(await canResend()).toBe(true);
      expect(await canResendOneTimeAnalyticsReport(db, { id: 'once', lineAccountId: 'account-b' })).toBe(false);
      expect(await requeue()).toBe('requeued');
      // 戻した後は、次の送信を待っている間なので、もう一度は戻せない。
      expect(await canResend()).toBe(false);
    });
    it.each(['report_build_failed', 'schedule_changed_before_send', null])('送り始める前の失敗（%s）は、宛先の記録が空でも戻す', async (code) => {
      sqlite.prepare("UPDATE analytics_report_runs SET delivery_results_json = '[]', error_code = ?").run(code);
      expect(await canResend()).toBe(true);
      expect(await requeue()).toBe('requeued');
    });
    it.each(['[]', '[{"status":"failed","retryable":true}]'])('送信中の失敗の符号がある回は、宛先の記録が %s でも戻さない', async (results) => {
      insertRun('older', '2026-09-07T00:00:00.000Z', 'failed', 'analytics_report_failed', 'failed');
      sqlite.prepare("UPDATE analytics_report_runs SET delivery_results_json = ? WHERE id = 'older'").run(results);
      await refused();
    });
    it('回が1つも無ければ戻さない', async () => {
      sqlite.prepare("DELETE FROM analytics_report_runs").run();
      await refused();
    });
    it('定期レポートは戻さない', async () => {
      sqlite.prepare("UPDATE analytics_report_schedules SET is_one_time = 0").run();
      await refused();
    });
    it('画面が読む20件より前に届いた回があっても戻さない', async () => {
      insertRun('oldest', '2026-08-01T00:00:00.000Z', 'partial', null, 'sent');
      for (let n = 10; n < 32; n += 1) insertRun(`r${n}`, `2026-08-${n}T00:00:00.000Z`, 'failed', null, 'failed');
      await refused();
    });
    it.each([
      ['配列でない結果', '{}'], ['文字だけの宛先', '["bad"]'], ['空の宛先', '[null]'], ['状態の無い宛先', '[{}]'],
      ['真偽でない印', '[{"status":"failed","retryable":1}]'], ['文字の印', '[{"status":"failed","retryable":"true"}]'],
    ])('読めない形（%s）があれば戻さず、履歴も読める', async (_name, results) => {
      insertRun('older', '2026-09-07T00:00:00.000Z', 'failed', null, 'failed');
      sqlite.prepare("UPDATE analytics_report_runs SET delivery_results_json = ? WHERE id = 'older'").run(results);
      await refused();
      const runs = await getAnalyticsReportRuns(db, { scheduleId: 'once', lineAccountId: 'account-a' });
      expect(runs.every((run) => Array.isArray(run.deliveryResults))).toBe(true);
    });
    it.each([
      ['届いた回', 'partial', null, 'sent', false],
      ['届いたか分からない宛先', 'partial', null, 'unknown', false],
      ['届いていない印の無い、前からの失敗', 'partial', null, 'failed', false],
      ['途中で止まった回', 'failed', 'worker_interrupted', 'failed', true],
      ['前の版の生の文が残る回', 'failed', 'D1_ERROR: x', 'failed', true],
      ['空の符号の回', 'failed', '', 'failed', true],
      ['送信中の回', 'running', null, 'failed', true],
    ])('過去に%sがあれば戻さない', async (_name, state, errorCode, status, retryable) => {
      insertRun('older', '2026-09-07T00:00:00.000Z', state, errorCode, status, retryable);
      await refused();
    });
    it('見た後に別の回が増えていたら、その回も失敗でも戻さない', async () => {
      insertRun('newer', '2026-09-08T12:00:00.000Z', 'failed', null, 'failed');
      expect(await requeue()).toBe('missing');
    });
    it('見た後に戻してからしまい直されていたら戻さない', async () => {
      expect(await requeue({ expectedUpdatedAt: '2026-09-08T00:30:00.000Z' })).toBe('missing');
    });
  });

  it('R454: しまった1回送信の直近分を一覧とは別に返す', async () => {
    expect(await getRecentOneTimeAnalyticsReportRuns(db, 'account-a')).toEqual([]);
    const schedule = await createAnalyticsReportSchedule(db, {
      lineAccountId: 'account-a', name: '1回送信', sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null,
      sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [{ kind: 'email', email: 'a@example.com', label: 'a@example.com' }],
      channels: ['email'], alertRules: [], nextRunAt: '2026-09-07T00:00:00.000Z',
      createdBy: 'staff-a', now: '2026-09-06T00:00:00.000Z', isOneTime: true,
    });
    await setAnalyticsReportScheduleStatus(db, {
      id: schedule.id, lineAccountId: 'account-a', status: 'archived',
      expectedUpdatedAt: schedule.updatedAt, now: '2026-09-07T01:00:00.000Z',
    });
    const recent = await getRecentOneTimeAnalyticsReportRuns(db, 'account-a');
    expect(recent).toHaveLength(1);
    expect(recent[0].schedule.id).toBe(schedule.id);
    expect(recent[0].lastRun).toBeNull();
    expect(await getRecentOneTimeAnalyticsReportRuns(db, 'account-b')).toEqual([]);
  });
  it('PKG39: 分析OFFの10件を保持しながら後ろのONの定期配信を選ぶ', async () => {
    sqlite.exec("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('off','account-a','feature.analytics','false'),('on','account-b','feature.analytics','true')");
    for (let i=0; i<11; i++) await createAnalyticsReportSchedule(db, {
      lineAccountId: i<10 ? 'account-a' : 'account-b', name: `Report${i}`, sections: ['friends'],
      savedAnalysisIds: [], cadence: 'weekly', weekday: 1, monthDay: null, sendTime: '09:00', timeZone: 'Asia/Tokyo', periodDays: 7,
      recipients: [], channels: ['dashboard'], alertRules: [], nextRunAt: i<10 ? '2026-10-01T00:00:00Z' : '2026-10-02T00:00:00Z',
      createdBy: 'staff', now: '2026-09-01T00:00:00Z',
    });
    for (let i=0; i<2; i++) expect((await claimDueAnalyticsReportSchedules(db, '2026-10-08T00:00:00Z')).map(row => row.lineAccountId)).toEqual(['account-b']);
    expect(sqlite.prepare("SELECT COUNT(*) n FROM analytics_report_schedules WHERE line_account_id='account-a' AND next_run_at='2026-10-01T00:00:00Z'").get()).toEqual({ n: 10 });
  });

});
