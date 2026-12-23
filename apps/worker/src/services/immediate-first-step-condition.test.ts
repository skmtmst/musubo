import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LineClient } from '@line-crm/line-sdk';
import {
  addTagToFriend,
  createScenario,
  createScenarioStep,
  createTag,
  enrollFriendInScenario,
  publishScenarioVersion,
  removeTagFromFriend,
  updateScenario,
  updateScenarioStep,
  type FriendScenario,
} from '@line-crm/db';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite';
import { pushImmediateFirstStep } from './immediate-first-step';
import { processStepDeliveries } from './step-delivery';

const linePushMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@line-crm/line-sdk', () => ({
  LineClient: vi.fn().mockImplementation(function () {
    return { pushMessage: linePushMock };
  }),
}));

vi.mock('./auto-track.js', () => ({
  decorateForFriendPush: vi.fn(async (_db: unknown, messageType: string, content: string) => ({
    messageType,
    content,
  })),
}));

vi.mock('./stealth.js', () => ({
  jitterDeliveryTime: (date: Date) => date,
  addJitter: () => 0,
  sleep: async () => undefined,
}));

const ctx = { defaultAccessToken: 'default-token', workerUrl: 'https://worker.example.com' };

function replyHarness() {
  let used = false;
  const sent: Array<{ token: string; messages: unknown[] }> = [];
  const client = {
    replyMessage: vi.fn(async (replyToken: string, messages: unknown[]) => {
      if (used) {
        const err = new Error('LINE API error: 400 Invalid reply token') as Error & { status?: number };
        err.status = 400;
        throw err;
      }
      used = true;
      sent.push({ token: replyToken, messages });
      return {};
    }),
  };
  return { sent, client, isUsed: () => used };
}

function cronLineClient() {
  const pushed: Array<{ to: string; messages: unknown[] }> = [];
  const client = {
    pushMessage: vi.fn(async (to: string, messages: unknown[]) => {
      pushed.push({ to, messages });
      return {};
    }),
  } as unknown as LineClient;
  return { pushed, client };
}

async function seedAccount(raw: SqliteD1['raw'], id = 'acc-1') {
  raw
    .prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active)
       VALUES (?, ?, 'テスト店', 'tok-1', 'sec-1', 1)`,
    )
    .run(id, `ch-${id}`);
}

async function createAccountScenario(db: D1Database, raw: SqliteD1['raw'], name: string, accountId = 'acc-1') {
  const scenario = await createScenario(db, { name, triggerType: 'manual' });
  raw.prepare(`UPDATE scenarios SET line_account_id = ? WHERE id = ?`).run(accountId, scenario.id);
  return scenario;
}

function tagHasCondition(tagId: string) {
  return JSON.stringify({
    operator: 'AND',
    rules: [{ type: 'tag_exists', value: tagId }],
  });
}

describe('即時の1通目における絞り込み・分岐条件の判定（実D1）', () => {
  let testDb: SqliteD1;

  beforeEach(async () => {
    testDb = createTestD1();
    vi.clearAllMocks();
    await seedAccount(testDb.raw);
  });

  it('target_condition_json に合う友だちには即時1通目を送り、2通目へ進める', async () => {
    const tag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    insertFriend(testDb.raw, 'friend-vip', { line_account_id: 'acc-1', line_user_id: 'U-vip' });
    await addTagToFriend(testDb.db, 'friend-vip', tag.id);

    const scenario = await createAccountScenario(testDb.db, testDb.raw, 'VIP案内');
    const step1 = await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'VIP限定1通目',
    });
    await updateScenarioStep(testDb.db, step1.id, { target_condition_json: tagHasCondition(tag.id) }, scenario.id);
    await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 1, delayMinutes: 60, messageType: 'text', messageContent: '2通目',
    });
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-match' });
    const enrollment = (await enrollFriendInScenario(testDb.db, 'friend-vip', scenario.id))!;

    const { sent, client } = replyHarness();
    const outcomes: string[] = [];
    const ok = await pushImmediateFirstStep(testDb.db, 'friend-vip', scenario.id, ctx, {
      enrollment: enrollment as FriendScenario,
      reply: { client, replyToken: 'rt-1' },
      onSendOutcome: (o) => outcomes.push(o),
    });

    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(outcomes).toEqual(['delivered']);
    const row = testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id) as { status: string; current_step_order: number };
    expect(row).toEqual({ status: 'active', current_step_order: 0 });
  });

  it('target_condition_json に合わない友だちには即時送信せず実行権を返し、cron が1回だけ2通目へ進める', async () => {
    const tag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    insertFriend(testDb.raw, 'friend-normal', { line_account_id: 'acc-1', line_user_id: 'U-normal' });

    const scenario = await createAccountScenario(testDb.db, testDb.raw, 'VIP案内');
    const step1 = await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'VIP限定1通目',
    });
    await updateScenarioStep(testDb.db, step1.id, { target_condition_json: tagHasCondition(tag.id) }, scenario.id);
    await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 1, delayMinutes: 60, messageType: 'text', messageContent: '全員向け2通目',
    });
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-unmatch-2' });
    const enrollment = (await enrollFriendInScenario(testDb.db, 'friend-normal', scenario.id))!;

    const { sent, client, isUsed } = replyHarness();
    const outcomes: string[] = [];
    const ok = await pushImmediateFirstStep(testDb.db, 'friend-normal', scenario.id, ctx, {
      enrollment: enrollment as FriendScenario,
      reply: { client, replyToken: 'rt-1' },
      onSendOutcome: (o) => outcomes.push(o),
    });

    expect(ok).toBe(false);
    expect(sent).toHaveLength(0);
    expect(isUsed()).toBe(false);
    expect(outcomes).toEqual([]);
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS c FROM messages_log`).get()).toEqual({ c: 0 });
    const afterImmediate = testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id) as { status: string; current_step_order: number };
    expect(afterImmediate).toEqual({ status: 'active', current_step_order: -1 });

    // cron に任せると、1通目を飛ばして2通目待ちへ進む（1通目は送らない）
    const { pushed, client: cronClient } = cronLineClient();
    await processStepDeliveries(testDb.db, cronClient, ctx.workerUrl);
    expect(pushed).toHaveLength(0);
    const afterCron = testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id) as { status: string; current_step_order: number };
    expect(afterCron).toEqual({ status: 'active', current_step_order: 0 });
  });

  it('1通のみのシナリオで条件に合わない時は即時に完了せず、cron が1回だけ完了処理と完了時アクションを行う', async () => {
    const vipTag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    const doneTag = await createTag(testDb.db, { name: '完了タグ', color: '#0000aa' });
    insertFriend(testDb.raw, 'friend-1', { line_account_id: 'acc-1', line_user_id: 'U-1' });

    const scenario = await createAccountScenario(testDb.db, testDb.raw, '1通のみ');
    const step1 = await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'VIP限定',
    });
    await updateScenarioStep(testDb.db, step1.id, { target_condition_json: tagHasCondition(vipTag.id) }, scenario.id);
    testDb.raw
      .prepare(
        `INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json)
         VALUES ('act-done', ?, 'scenario_completed', 0, 'tag', ?)`,
      )
      .run(scenario.id, JSON.stringify({ op: 'add', tagIds: [doneTag.id] }));
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-single' });
    const enrollment = (await enrollFriendInScenario(testDb.db, 'friend-1', scenario.id))!;

    const ok = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      enrollment: enrollment as FriendScenario,
    });
    expect(ok).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id))
      .toEqual({ status: 'active', current_step_order: -1 });
    expect(testDb.raw.prepare(`SELECT 1 FROM friend_tags WHERE friend_id = 'friend-1' AND tag_id = ?`).get(doneTag.id)).toBeUndefined();

    const { pushed, client: cronClient } = cronLineClient();
    await processStepDeliveries(testDb.db, cronClient, ctx.workerUrl);
    expect(pushed).toHaveLength(0);
    expect(testDb.raw.prepare(`SELECT status FROM friend_scenarios WHERE id = ?`).get(enrollment.id)).toEqual({ status: 'completed' });
    expect(testDb.raw.prepare(`SELECT 1 FROM friend_tags WHERE friend_id = 'friend-1' AND tag_id = ?`).get(doneTag.id)).toBeDefined();
  });

  it('condition_type（分岐つき）に合わない時は即時送信せず、cron が1回だけ next_step_on_false へ分岐する', async () => {
    const vipTag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    insertFriend(testDb.raw, 'friend-1', { line_account_id: 'acc-1', line_user_id: 'U-1' });

    const scenario = await createAccountScenario(testDb.db, testDb.raw, '分岐シナリオ');
    const step1 = await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'VIP向け1通目',
    });
    await updateScenarioStep(
      testDb.db,
      step1.id,
      { condition_type: 'tag_exists', condition_value: vipTag.id, next_step_on_false: 2 },
      scenario.id,
    );
    await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 1, delayMinutes: 60, messageType: 'text', messageContent: 'VIP続き',
    });
    await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 2, delayMinutes: 60, messageType: 'text', messageContent: '非VIP向け分岐先',
    });
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-branch' });
    const enrollment = (await enrollFriendInScenario(testDb.db, 'friend-1', scenario.id))!;

    const ok = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      enrollment: enrollment as FriendScenario,
    });
    expect(ok).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id))
      .toEqual({ status: 'active', current_step_order: -1 });

    // cron が next_step_on_false=2 へ分岐（次の取得で step_order=2 が選ばれるよう current_step_order=1 になる）
    const { pushed, client: cronClient } = cronLineClient();
    await processStepDeliveries(testDb.db, cronClient, ctx.workerUrl);
    expect(pushed).toHaveLength(0);
    expect(testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id))
      .toEqual({ status: 'active', current_step_order: 1 });
  });

  it('壊れた target_condition_json（不正 JSON）や未知の condition_type では即時送信せず実行権を返す', async () => {
    insertFriend(testDb.raw, 'friend-1', { line_account_id: 'acc-1', line_user_id: 'U-1' });

    const scenario = await createAccountScenario(testDb.db, testDb.raw, '壊れ条件');
    const step1 = await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: '1通目',
    });
    await updateScenarioStep(testDb.db, step1.id, { target_condition_json: '{broken json' }, scenario.id);
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-broken-json' });
    const enrollment = (await enrollFriendInScenario(testDb.db, 'friend-1', scenario.id))!;

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ok = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      enrollment: enrollment as FriendScenario,
    });
    errorSpy.mockRestore();

    expect(ok).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id))
      .toEqual({ status: 'active', current_step_order: -1 });

    // 未知の condition_type
    const scenario2 = await createAccountScenario(testDb.db, testDb.raw, '未知種別');
    const step2 = await createScenarioStep(testDb.db, {
      scenarioId: scenario2.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: '1通目',
    });
    testDb.raw.prepare(`UPDATE scenario_steps SET condition_type = 'unknown_cond', condition_value = 'x' WHERE id = ?`).run(step2.id);
    await publishScenarioVersion(testDb.db, scenario2.id, { staffId: null, idempotencyKey: 'k-unknown-cond' });
    const enrollment2 = (await enrollFriendInScenario(testDb.db, 'friend-1', scenario2.id))!;

    const errorSpy2 = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ok2 = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario2.id, ctx, {
      enrollment: enrollment2 as FriendScenario,
    });
    errorSpy2.mockRestore();

    expect(ok2).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment2.id))
      .toEqual({ status: 'active', current_step_order: -1 });
  });

  it('シナリオ全体の配信対象（audience_condition_json）に合わない時も即時送信せず実行権を返す', async () => {
    const vipTag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    insertFriend(testDb.raw, 'friend-1', { line_account_id: 'acc-1', line_user_id: 'U-1' });

    const scenario = await createAccountScenario(testDb.db, testDb.raw, '全体条件あり');
    await updateScenario(testDb.db, scenario.id, { audience_condition_json: tagHasCondition(vipTag.id) });
    await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: '全体VIP限定',
    });
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-aud' });
    const enrollment = (await enrollFriendInScenario(testDb.db, 'friend-1', scenario.id))!;

    const ok = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      enrollment: enrollment as FriendScenario,
    });
    expect(ok).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id))
      .toEqual({ status: 'active', current_step_order: -1 });
  });

  it('条件判定中に DB エラーで失敗した時は送らず、進めず、実行権を返して false を返す', async () => {
    const vipTag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    insertFriend(testDb.raw, 'friend-1', { line_account_id: 'acc-1', line_user_id: 'U-1' });

    const scenario = await createAccountScenario(testDb.db, testDb.raw, '判定失敗');
    const step1 = await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'VIP限定',
    });
    await updateScenarioStep(testDb.db, step1.id, { condition_type: 'tag_exists', condition_value: vipTag.id }, scenario.id);
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-eval-err' });
    const enrollment = (await enrollFriendInScenario(testDb.db, 'friend-1', scenario.id))!;

    // friend_tags 参照時だけ一時失敗させる DB ラッパ
    const baseDb = testDb.db;
    const flakyDb = {
      prepare: (sql: string) => {
        if (sql.includes('FROM friend_tags')) {
          return {
            bind: () => ({
              first: async () => { throw new Error('D1 transient during condition check'); },
              all: async () => { throw new Error('D1 transient during condition check'); },
            }),
          };
        }
        return baseDb.prepare(sql);
      },
      batch: baseDb.batch.bind(baseDb),
    } as unknown as D1Database;

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ok = await pushImmediateFirstStep(flakyDb, 'friend-1', scenario.id, ctx, {
      enrollment: enrollment as FriendScenario,
    });
    errorSpy.mockRestore();

    expect(ok).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollment.id))
      .toEqual({ status: 'active', current_step_order: -1 });
  });

  it('every-click で条件に合わない人は送られず、何度開いても登録が増えず、完了処理も1回しか動かない', async () => {
    const vipTag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    const doneTag = await createTag(testDb.db, { name: '完了タグ', color: '#0000aa' });
    insertFriend(testDb.raw, 'friend-1', { line_account_id: 'acc-1', line_user_id: 'U-1' });

    const scenario = await createAccountScenario(testDb.db, testDb.raw, 'クリック限定');
    const step1 = await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'VIP限定特典',
    });
    await updateScenarioStep(testDb.db, step1.id, { target_condition_json: tagHasCondition(vipTag.id) }, scenario.id);
    testDb.raw
      .prepare(
        `INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json)
         VALUES ('act-click-done', ?, 'scenario_completed', 0, 'tag', ?)`,
      )
      .run(scenario.id, JSON.stringify({ op: 'add', tagIds: [doneTag.id] }));
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-every-click' });

    const countEnrollments = () =>
      (testDb.raw.prepare(`SELECT COUNT(*) AS c FROM friend_scenarios WHERE friend_id = 'friend-1' AND scenario_id = ?`).get(scenario.id) as { c: number }).c;

    // 1回目クリック：送らない。cron に任せる初回登録は高々1件
    const click1 = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      mode: 'every-click',
      targetLineUserId: 'U-1',
    });
    expect(click1).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(countEnrollments()).toBe(1);

    // 2回目クリック（cron 前）：送らない・登録が増えない
    const click2 = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      mode: 'every-click',
      targetLineUserId: 'U-1',
    });
    expect(click2).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(countEnrollments()).toBe(1);

    // cron が1回だけスキップ＆完了処理
    const { pushed, client: cronClient } = cronLineClient();
    await processStepDeliveries(testDb.db, cronClient, ctx.workerUrl);
    expect(pushed).toHaveLength(0);
    expect(testDb.raw.prepare(`SELECT status FROM friend_scenarios WHERE friend_id = 'friend-1' AND scenario_id = ?`).get(scenario.id))
      .toEqual({ status: 'completed' });

    // 完了後に3回目・4回目クリックしても、送らない・登録が増えない・完了処理を繰り返さない
    const click3 = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      mode: 'every-click',
      targetLineUserId: 'U-1',
    });
    const click4 = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      mode: 'every-click',
      targetLineUserId: 'U-1',
    });
    expect(click3).toBe(false);
    expect(click4).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(countEnrollments()).toBe(1);

    // その後 VIP タグが付いて条件一致になれば、次のクリックで1通目が届く
    await addTagToFriend(testDb.db, 'friend-1', vipTag.id);
    const clickAfterVip = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      mode: 'every-click',
      targetLineUserId: 'U-1',
    });
    expect(clickAfterVip).toBe(true);
    expect(linePushMock).toHaveBeenCalledTimes(1);

    // さらに VIP タグが外れた後のクリックでは送らない・登録が増えない
    await removeTagFromFriend(testDb.db, 'friend-1', vipTag.id);
    testDb.raw.prepare(`DELETE FROM messages_log`).run(); // 60秒クールダウンを過ぎた状況を模擬
    const beforeAfterUnvip = countEnrollments();
    const clickAfterUnvip = await pushImmediateFirstStep(testDb.db, 'friend-1', scenario.id, ctx, {
      mode: 'every-click',
      targetLineUserId: 'U-1',
    });
    expect(clickAfterUnvip).toBe(false);
    expect(linePushMock).toHaveBeenCalledTimes(1);
    expect(countEnrollments()).toBe(beforeAfterUnvip);
  });

  it('同時に2つの入口から呼んでも、条件一致は1通だけ、条件不一致は0通で実行権が残らない', async () => {
    const vipTag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    insertFriend(testDb.raw, 'friend-vip', { line_account_id: 'acc-1', line_user_id: 'U-vip' });
    insertFriend(testDb.raw, 'friend-no', { line_account_id: 'acc-1', line_user_id: 'U-no' });
    await addTagToFriend(testDb.db, 'friend-vip', vipTag.id);

    const scenario = await createAccountScenario(testDb.db, testDb.raw, '同時入口');
    const step1 = await createScenarioStep(testDb.db, {
      scenarioId: scenario.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'VIP限定',
    });
    await updateScenarioStep(testDb.db, step1.id, { target_condition_json: tagHasCondition(vipTag.id) }, scenario.id);
    await publishScenarioVersion(testDb.db, scenario.id, { staffId: null, idempotencyKey: 'k-concurrent' });

    const enrollVip = (await enrollFriendInScenario(testDb.db, 'friend-vip', scenario.id))!;
    const [r1, r2] = await Promise.all([
      pushImmediateFirstStep(testDb.db, 'friend-vip', scenario.id, ctx, { enrollment: enrollVip as FriendScenario }),
      pushImmediateFirstStep(testDb.db, 'friend-vip', scenario.id, ctx, { mode: 'every-click', targetLineUserId: 'U-vip' }),
    ]);
    expect([r1, r2].filter(Boolean)).toHaveLength(1);
    expect(linePushMock).toHaveBeenCalledTimes(1);

    linePushMock.mockClear();
    const enrollNo = (await enrollFriendInScenario(testDb.db, 'friend-no', scenario.id))!;
    const [u1, u2] = await Promise.all([
      pushImmediateFirstStep(testDb.db, 'friend-no', scenario.id, ctx, { enrollment: enrollNo as FriendScenario }),
      pushImmediateFirstStep(testDb.db, 'friend-no', scenario.id, ctx, { mode: 'every-click', targetLineUserId: 'U-no' }),
    ]);
    expect(u1).toBe(false);
    expect(u2).toBe(false);
    expect(linePushMock).not.toHaveBeenCalled();
    expect(testDb.raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE id = ?`).get(enrollNo.id))
      .toEqual({ status: 'active', current_step_order: -1 });
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS c FROM friend_scenarios WHERE friend_id = 'friend-no' AND scenario_id = ?`).get(scenario.id))
      .toEqual({ c: 1 });
  });

  it('1本目が条件不一致で送らない時は replyToken を消費せず、2本目の条件一致シナリオが無料で返信できる', async () => {
    const vipTag = await createTag(testDb.db, { name: 'VIP', color: '#00aa00' });
    insertFriend(testDb.raw, 'friend-1', { line_account_id: 'acc-1', line_user_id: 'U-1' });

    const scn1 = await createAccountScenario(testDb.db, testDb.raw, 'VIPのみ');
    const s1 = await createScenarioStep(testDb.db, {
      scenarioId: scn1.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'VIP案内',
    });
    await updateScenarioStep(testDb.db, s1.id, { target_condition_json: tagHasCondition(vipTag.id) }, scn1.id);
    await publishScenarioVersion(testDb.db, scn1.id, { staffId: null, idempotencyKey: 'k-rt-1' });
    const e1 = (await enrollFriendInScenario(testDb.db, 'friend-1', scn1.id))!;

    const scn2 = await createAccountScenario(testDb.db, testDb.raw, '全員向け');
    await createScenarioStep(testDb.db, {
      scenarioId: scn2.id, stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: 'ようこそ',
    });
    await publishScenarioVersion(testDb.db, scn2.id, { staffId: null, idempotencyKey: 'k-rt-2' });
    const e2 = (await enrollFriendInScenario(testDb.db, 'friend-1', scn2.id))!;

    const { sent, client } = replyHarness();
    const firstSent = await pushImmediateFirstStep(testDb.db, 'friend-1', scn1.id, ctx, {
      enrollment: e1 as FriendScenario,
      reply: { client, replyToken: 'rt-once' },
    });
    const secondSent = await pushImmediateFirstStep(testDb.db, 'friend-1', scn2.id, ctx, {
      enrollment: e2 as FriendScenario,
      reply: { client, replyToken: 'rt-once' },
    });

    expect(firstSent).toBe(false);
    expect(secondSent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0].messages)).toContain('ようこそ');
  });
});
