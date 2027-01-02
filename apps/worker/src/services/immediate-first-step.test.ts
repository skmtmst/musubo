import { describe, it, expect, vi, beforeEach } from 'vitest';

/** 即時初回文の once・every-click・無料 reply を検証する。once は cron と実行権を共有し、間隔内は送らず通番を進める。every-click は登録前に間隔を確認し、初回未送信なら実行権を取る。reply の履歴は実際の送信方式から決める。 */

const PINNED1 = {
  id: 'v-1:1',
  step_order: 1,
  delay_minutes: 0,
  message_type: 'text',
  message_content: 'welcome!',
  on_reach_tag_id: null,
  live_step_id: 'step-1',
  template_id_at_send: null,
  question_json: null,
  is_draft: 0,
};
const PINNED2 = {
  id: 'v-1:2',
  step_order: 2,
  delay_minutes: 60,
  message_type: 'text',
  message_content: 'second',
  on_reach_tag_id: null,
  live_step_id: 'step-2',
  template_id_at_send: null,
  question_json: null,
  is_draft: 0,
};
const PINNED_SOURCE = {
  deliveryMode: 'relative',
  audienceConditionJson: null,
  onCompleteMode: 'pause',
  onCompleteScenarioId: null,
  steps: [PINNED1, PINNED2],
  pinnedVersionId: 'v-1',
};

const dbMocks = vi.hoisted(() => ({
  findForeignScenarioDelivery: vi.fn(async () => null),
  scenarioTagCondition: vi.fn((scenarioId: string, tagId: string) => ({ sql: 'tag', binds: [scenarioId, tagId] })),
  getScenarioById: vi.fn(),
  isOperationCapabilityStopped: vi.fn(async () => false),
  getScenarioPublishedVersion: vi.fn(),
  getStepsForDelivery: vi.fn(),
  scenarioStepExists: vi.fn(),
  getFriendById: vi.fn(),
  computeNextDeliveryAt: vi.fn(),
  advanceFriendScenario: vi.fn(),
  completeFriendScenario: vi.fn(),
  claimFriendScenarioForDelivery: vi.fn(),
  enrollFriendInScenario: vi.fn(),
  getLineAccountByChannelId: vi.fn(),
  getLineAccountById: vi.fn(),
  addTagToFriend: vi.fn(),
  jstNow: vi.fn(),
  toJstString: vi.fn(),
}));
vi.mock('@line-crm/db', () => dbMocks);

const lineClientMock = vi.hoisted(() => ({
  pushMessage: vi.fn(),
  replyMessage: vi.fn(),
}));
vi.mock('@line-crm/line-sdk', () => ({
  LineClient: vi.fn().mockImplementation(function () { return lineClientMock; }),
}));

vi.mock('./line-message.js', () => ({
  buildMessage: vi.fn((type: string, content: string) => ({ type, text: content })),
}));
vi.mock('./message-interpolation.js', () => ({
  expandVariables: vi.fn((content: string) => content),
}));
vi.mock('./step-metadata.js', () => ({
  resolveMetadata: vi.fn(async () => ({})),
}));
vi.mock('./message-log-payload.js', () => ({
  messageToLogPayload: vi.fn((msg: { type: string; text?: string; altText?: string }) => ({
    messageType: msg.type,
    content: msg.text ?? msg.altText ?? '',
  })),
}));

// cron と同じ文面加工を使う。既定は恒等変換とし、加工の試験だけで差し替える。
const autoTrackMocks = vi.hoisted(() => ({
  decorateForFriendPush: vi.fn(),
}));
vi.mock('./auto-track.js', () => autoTrackMocks);

import { pushImmediateFirstStep } from './immediate-first-step.js';

const STEP1 = { id: 'step-1', step_order: 1, delay_minutes: 0, on_reach_tag_id: null };
const STEP2 = { id: 'step-2', step_order: 2, delay_minutes: 60 };

interface DbCall {
  sql: string;
  args: unknown[];
}

/** 発行 SQL と引数を記録し、送信履歴の確認と購読の代替取得をそれぞれの試験値へ対応させる。 */
function makeDb(opts: { cooldownHit?: boolean; enrollmentLookup?: { id: string; current_step_order: number; published_version_id?: string | null } | null } = {}) {
  const calls: DbCall[] = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => {
        calls.push({ sql, args });
        return {
          first: async () => {
            if (sql.includes('FROM messages_log')) return opts.cooldownHit ? { 1: 1 } : null;
            if (sql.includes('FROM friend_scenarios')) {
              return opts.enrollmentLookup === undefined
                ? { id: 'fs-1', current_step_order: 0, published_version_id: 'v-1' }
                : opts.enrollmentLookup;
            }
            return null;
          },
          run: async () => ({ meta: { changes: 1 } }),
        };
      },
    }),
  } as unknown as D1Database;
  return { db, calls };
}

const ctx = { defaultAccessToken: 'default-token', workerUrl: 'https://worker.example.com' };

function insertedLog(calls: DbCall[]): DbCall | undefined {
  return calls.find((c) => c.sql.includes('INSERT INTO messages_log'));
}

function claimReleased(calls: DbCall[]): boolean {
  return calls.some((c) => c.sql.includes(`status = 'active'`) && c.sql.includes(`status = 'delivering'`));
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.jstNow.mockReturnValue('2026-07-19T12:00:00.000+09:00');
  dbMocks.toJstString.mockImplementation((d: Date) => d.toISOString());
  // 遅延0は現在、それ以外は現在に遅延を加えた時刻を予定する。
  dbMocks.computeNextDeliveryAt.mockImplementation(
    (_scenario: unknown, step: { delay_minutes: number }, args: { now: Date }) =>
      new Date(args.now.getTime() + (step.delay_minutes ?? 0) * 60_000),
  );
  dbMocks.getScenarioById.mockResolvedValue({
    id: 'scn-1',
    is_active: 1,
    delivery_mode: 'relative',
  });
  dbMocks.getScenarioPublishedVersion.mockResolvedValue({ id: 'v-1', scenario_id: 'scn-1' });
  dbMocks.getStepsForDelivery.mockResolvedValue(PINNED_SOURCE);
  dbMocks.scenarioStepExists.mockResolvedValue(true);
  dbMocks.getFriendById.mockResolvedValue({
    id: 'friend-1',
    line_user_id: 'U-1',
    line_account_id: null,
    user_id: null,
    metadata: '{}',
  });
  dbMocks.claimFriendScenarioForDelivery.mockResolvedValue(true);
  dbMocks.enrollFriendInScenario.mockResolvedValue({ id: 'fs-1', current_step_order: 0, published_version_id: 'v-1' });
  lineClientMock.pushMessage.mockResolvedValue({});
  lineClientMock.replyMessage.mockResolvedValue({});
  autoTrackMocks.decorateForFriendPush.mockImplementation(
    async (_db: unknown, messageType: string, content: string) => ({ messageType, content }),
  );
});

describe("mode 'once' (default) — claim protocol with the cron", () => {
  it('claims, pushes step 1, logs, and advances to step 2', async () => {
    const { db, calls } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });

    expect(sent).toBe(true);
    expect(dbMocks.claimFriendScenarioForDelivery).toHaveBeenCalledWith(db, 'fs-1', 0);
    expect(lineClientMock.pushMessage).toHaveBeenCalledWith('U-1', [{ type: 'text', text: 'welcome!' }], undefined);
    const log = insertedLog(calls);
    expect(log).toBeDefined();
    // 未指定の送信方式は、7番目の引数を NULL に保つ。
    expect(log!.args[5]).toBe(null);
    expect(dbMocks.advanceFriendScenario).toHaveBeenCalledWith(db, 'fs-1', 1, expect.any(String));
    expect(dbMocks.completeFriendScenario).not.toHaveBeenCalled();
  });

  it('sends and logs every message in a question template used as the immediate first step', async () => {
    dbMocks.getStepsForDelivery.mockResolvedValue({
      ...PINNED_SOURCE,
      steps: [
        {
          ...PINNED1,
          message_content: '続けますか？',
          template_id_at_send: 'question-template-1',
          question_json: JSON.stringify({
            intro: '{{name}}さんへ確認です',
            text: '続けますか？',
            tapMode: 'single',
            choices: [{ label: 'はい', behavior: 'none' }],
          }),
        },
        PINNED2,
      ],
    });
    const { db, calls } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });

    expect(sent).toBe(true);
    expect(lineClientMock.pushMessage).toHaveBeenCalledWith('U-1', [
      { type: 'text', text: '{{name}}さんへ確認です' },
      expect.objectContaining({ type: 'flex', altText: '続けますか？' }),
    ], undefined);
    expect(calls.filter((call) => call.sql.includes('INSERT INTO messages_log'))).toHaveLength(2);
    expect(autoTrackMocks.decorateForFriendPush).not.toHaveBeenCalled();
  });

  it('backs off without pushing when the cron already claimed the enrollment', async () => {
    dbMocks.claimFriendScenarioForDelivery.mockResolvedValue(false);
    const { db } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(sent).toBe(false);
    expect(lineClientMock.pushMessage).not.toHaveBeenCalled();
    expect(dbMocks.advanceFriendScenario).not.toHaveBeenCalled();
  });

  it('advances WITHOUT pushing on a cooldown hit (racing sender already delivered step 1)', async () => {
    const { db } = makeDb({ cooldownHit: true });
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(sent).toBe(false);
    expect(lineClientMock.pushMessage).not.toHaveBeenCalled();
    expect(dbMocks.advanceFriendScenario).toHaveBeenCalledWith(db, 'fs-1', 1, expect.any(String));
  });

  it('releases the claim when the push API fails so the cron retries on schedule', async () => {
    lineClientMock.pushMessage.mockRejectedValue(new Error('LINE 500'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, calls } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(sent).toBe(false);
    expect(claimReleased(calls)).toBe(true);
    expect(dbMocks.advanceFriendScenario).not.toHaveBeenCalled();
    expect(insertedLog(calls)).toBeUndefined();
    errorSpy.mockRestore();
  });

  it('never sends for a paused scenario (is_active = 0) — same gate as the cron', async () => {
    dbMocks.getScenarioById.mockResolvedValue({
      id: 'scn-1',
      is_active: 0,
      delivery_mode: 'relative',
      steps: [STEP1, STEP2],
    });
    const { db } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(sent).toBe(false);
    expect(dbMocks.claimFriendScenarioForDelivery).not.toHaveBeenCalled();
    expect(lineClientMock.pushMessage).not.toHaveBeenCalled();
  });

  it('skipCooldown bypasses the duplicate probe so a re-follow within 60s still gets its welcome', async () => {
    const { db } = makeDb({ cooldownHit: true });
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
      skipCooldown: true,
    });
    expect(sent).toBe(true);
    expect(lineClientMock.pushMessage).toHaveBeenCalled();
    expect(dbMocks.advanceFriendScenario).toHaveBeenCalledWith(db, 'fs-1', 1, expect.any(String));
  });

  it('advances (best effort) in the outer catch when the send succeeded but logging threw — cron must not re-send', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls: Array<{ sql: string }> = [];
    const db = {
      prepare: (sql: string) => ({
        bind: () => {
          calls.push({ sql });
          return {
            first: async () => {
              if (sql.includes('FROM friend_scenarios')) {
                return { id: 'fs-1', current_step_order: 0, published_version_id: 'v-1' };
              }
              return null;
            },
            run: async () => {
              if (sql.includes('INSERT INTO messages_log')) throw new Error('D1 transient');
              return { meta: { changes: 1 } };
            },
          };
        },
      }),
    } as unknown as D1Database;
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(sent).toBe(true); // 外部への送信は既に成功している。
    expect(dbMocks.advanceFriendScenario).toHaveBeenCalledWith(db, 'fs-1', 1, expect.any(String));
    // 通番を進めた後は実行権を保持したままにしない。
    expect(calls.some((c) => c.sql.includes(`status = 'delivering'`) && c.sql.includes(`status = 'active'`))).toBe(false);
    errorSpy.mockRestore();
  });

  it('returns before claiming when step 1 is not immediate (delay > 0)', async () => {
    dbMocks.getStepsForDelivery.mockResolvedValue({
      ...PINNED_SOURCE,
      steps: [{ ...PINNED1, delay_minutes: 30 }, PINNED2],
    });
    const { db } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(sent).toBe(false);
    expect(dbMocks.claimFriendScenarioForDelivery).not.toHaveBeenCalled();
    expect(lineClientMock.pushMessage).not.toHaveBeenCalled();
  });

  it('schedules step 2 at JST wall time WITHOUT double-applying the +9h offset', async () => {
    // 入力は日本時間へずらした計算用の時刻なので、直列化では表示形式だけを替え、時差を二重加算しない。
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-07-19T03:00:00.000Z')); // 12:00 JST
      const { db } = makeDb();
      await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
        enrollment: { id: 'fs-1', current_step_order: 0 },
      });
      // 次の通は60分後の13時 JSTを予定する。
      expect(dbMocks.advanceFriendScenario).toHaveBeenCalledWith(
        db,
        'fs-1',
        1,
        '2026-07-19T13:00:00.000+09:00',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('completes the enrollment when the scenario has a single step', async () => {
    dbMocks.getStepsForDelivery.mockResolvedValue({ ...PINNED_SOURCE, steps: [PINNED1] });
    const { db } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(sent).toBe(true);
    expect(dbMocks.completeFriendScenario).toHaveBeenCalledWith(db, 'fs-1');
    expect(dbMocks.advanceFriendScenario).not.toHaveBeenCalled();
  });
});

describe("mode 'every-click' — click-campaign re-delivery", () => {
  const everyClick = { mode: 'every-click' as const, targetLineUserId: 'U-token' };

  it('checks the cooldown BEFORE enrolling and skips entirely on a hit', async () => {
    const { db } = makeDb({ cooldownHit: true });
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, everyClick);
    expect(sent).toBe(false);
    // cron が再送する初回待ちの行を残さない。
    expect(dbMocks.enrollFriendInScenario).not.toHaveBeenCalled();
    expect(lineClientMock.pushMessage).not.toHaveBeenCalled();
    expect(dbMocks.advanceFriendScenario).not.toHaveBeenCalled();
  });

  it('enrolls, claims the fresh row (fencing the cron), pushes to targetLineUserId, and advances it', async () => {
    const { db, calls } = makeDb({ enrollmentLookup: null });
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, everyClick);
    expect(sent).toBe(true);
    expect(dbMocks.enrollFriendInScenario).toHaveBeenCalledWith(db, 'friend-1', 'scn-1');
    // 新規購読は既に期限到達しているため、push と cron の競合を実行権で防ぐ。
    expect(dbMocks.claimFriendScenarioForDelivery).toHaveBeenCalledWith(db, 'fs-1', 0);
    // 宛先は未完成の友だち行でなく、検証済み ID トークンの LINE 利用者 ID を使う。
    expect(lineClientMock.pushMessage).toHaveBeenCalledWith('U-token', [{ type: 'text', text: 'welcome!' }], undefined);
    expect(insertedLog(calls)).toBeDefined();
    expect(dbMocks.advanceFriendScenario).toHaveBeenCalledWith(db, 'fs-1', 1, expect.any(String));
  });

  it('skips the push when the claim fails — a concurrent deliverer (cron / follow webhook) owns step 1', async () => {
    dbMocks.claimFriendScenarioForDelivery.mockResolvedValue(false);
    const { db } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, everyClick);
    expect(sent).toBe(false);
    expect(lineClientMock.pushMessage).not.toHaveBeenCalled();
    expect(dbMocks.advanceFriendScenario).not.toHaveBeenCalled();
  });

  it('re-click (already enrolled and advanced): pushes again but leaves the enrollment alone', async () => {
    dbMocks.enrollFriendInScenario.mockResolvedValue(null);
    const { db } = makeDb({ enrollmentLookup: { id: 'fs-1', current_step_order: 1, published_version_id: 'v-1' } });
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, everyClick);
    expect(sent).toBe(true);
    expect(lineClientMock.pushMessage).toHaveBeenCalled();
    expect(dbMocks.advanceFriendScenario).not.toHaveBeenCalled();
    expect(dbMocks.completeFriendScenario).not.toHaveBeenCalled();
    expect(dbMocks.claimFriendScenarioForDelivery).not.toHaveBeenCalled();
  });

  it('repairs a stale behind row: re-click with an active step-0 enrollment advances it', async () => {
    dbMocks.enrollFriendInScenario.mockResolvedValue(null);
    const { db } = makeDb({ enrollmentLookup: { id: 'fs-stale', current_step_order: 0, published_version_id: 'v-1' } });
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, everyClick);
    expect(sent).toBe(true);
    expect(dbMocks.advanceFriendScenario).toHaveBeenCalledWith(db, 'fs-stale', 1, expect.any(String));
  });

  it('resolves the account token from accountChannelId before friend.line_account_id', async () => {
    dbMocks.getLineAccountByChannelId.mockResolvedValue({ channel_access_token: 'acct-token' });
    const { LineClient } = await import('@line-crm/line-sdk');
    const { db } = makeDb();
    await pushImmediateFirstStep(
      db,
      'friend-1',
      'scn-1',
      { ...ctx, accountChannelId: 'CH-1' },
      everyClick,
    );
    expect(dbMocks.getLineAccountByChannelId).toHaveBeenCalledWith(db, 'CH-1');
    expect(vi.mocked(LineClient)).toHaveBeenCalledWith('acct-token');
    expect(dbMocks.getLineAccountById).not.toHaveBeenCalled();
  });
});

describe('reply option — webhook follow sends via the free reply token', () => {
  it('sends with replyMessage, never constructs a push client, and logs delivery_type=reply', async () => {
    const { LineClient } = await import('@line-crm/line-sdk');
    const replyClient = { replyMessage: vi.fn().mockResolvedValue({}) };
    const { db, calls } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
      reply: { client: replyClient, replyToken: 'rt-1' },
    });
    expect(sent).toBe(true);
    expect(replyClient.replyMessage).toHaveBeenCalledWith('rt-1', [{ type: 'text', text: 'welcome!' }]);
    expect(lineClientMock.pushMessage).not.toHaveBeenCalled();
    expect(vi.mocked(LineClient)).not.toHaveBeenCalled();
    const log = insertedLog(calls);
    expect(log!.args[5]).toBe('reply');
    expect(dbMocks.advanceFriendScenario).toHaveBeenCalledWith(db, 'fs-1', 1, expect.any(String));
  });

  it('releases the claim when the reply fails (token consumed) so the cron pushes on schedule', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const replyClient = { replyMessage: vi.fn().mockRejectedValue(new Error('Invalid reply token')) };
    const { db, calls } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
      reply: { client: replyClient, replyToken: 'rt-used' },
    });
    expect(sent).toBe(false);
    expect(claimReleased(calls)).toBe(true);
    expect(dbMocks.advanceFriendScenario).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe('decoration — cron parity via the shared decorateForFriendPush pipeline', () => {
  it('pipes expanded content through decorateForFriendPush and sends/logs the decorated output', async () => {
    autoTrackMocks.decorateForFriendPush.mockResolvedValue({
      messageType: 'flex',
      content: 'tracked!&f=friend-1',
    });
    const { db, calls } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });

    expect(sent).toBe(true);
    // 定期配信と同じ共通関数・引数で加工する。
    expect(autoTrackMocks.decorateForFriendPush).toHaveBeenCalledWith(
      db,
      'text',
      'welcome!',
      ctx.workerUrl,
      { lineAccountId: null, friendId: 'friend-1', sourceContent: 'welcome!', resolveShared: expect.any(Function) },
    );
    // LINE に届く内容と履歴の両方が、cron と同じ加工後のメッセージになることを確かめる。
    expect(lineClientMock.pushMessage).toHaveBeenCalledWith('U-1', [
      { type: 'flex', text: 'tracked!&f=friend-1' },
    ], undefined);
    const log = insertedLog(calls);
    expect(log!.args[2]).toBe('flex');
    expect(log!.args[3]).toBe('tracked!&f=friend-1');
  });

  it('owns tracked links by the friend’s line_account_id when it is wired', async () => {
    dbMocks.getFriendById.mockResolvedValue({
      id: 'friend-1',
      line_user_id: 'U-1',
      line_account_id: 'acct-7',
      user_id: null,
      metadata: '{}',
    });
    const { db } = makeDb();
    await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(autoTrackMocks.decorateForFriendPush).toHaveBeenCalledWith(
      db,
      'text',
      'welcome!',
      ctx.workerUrl,
      { lineAccountId: 'acct-7', friendId: 'friend-1', sourceContent: 'welcome!', resolveShared: expect.any(Function) },
    );
  });

  it('falls back to the caller-resolved account as link owner when friend.line_account_id is not yet wired (LIFF-before-webhook)', async () => {
    dbMocks.getLineAccountByChannelId.mockResolvedValue({
      id: 'acct-9',
      channel_access_token: 'tok-9',
    });
    const { db } = makeDb();
    await pushImmediateFirstStep(
      db,
      'friend-1',
      'scn-1',
      { ...ctx, accountChannelId: 'CH-9' },
      { enrollment: { id: 'fs-1', current_step_order: 0 } },
    );
    expect(dbMocks.getLineAccountByChannelId).toHaveBeenCalledWith(db, 'CH-9');
    expect(autoTrackMocks.decorateForFriendPush).toHaveBeenCalledWith(
      db,
      'text',
      'welcome!',
      ctx.workerUrl,
      { lineAccountId: 'acct-9', friendId: 'friend-1', sourceContent: 'welcome!', resolveShared: expect.any(Function) },
    );
  });

  it('passes workerUrl through even when unset — the helper is the single no-op gate', async () => {
    const { db } = makeDb();
    const sent = await pushImmediateFirstStep(
      db,
      'friend-1',
      'scn-1',
      { defaultAccessToken: 'default-token' },
      { enrollment: { id: 'fs-1', current_step_order: 0 } },
    );
    expect(sent).toBe(true);
    expect(autoTrackMocks.decorateForFriendPush).toHaveBeenCalledWith(
      db,
      'text',
      'welcome!',
      undefined,
      { lineAccountId: null, friendId: 'friend-1', sourceContent: 'welcome!', resolveShared: expect.any(Function) },
    );
    expect(lineClientMock.pushMessage).toHaveBeenCalledWith('U-1', [{ type: 'text', text: 'welcome!' }], undefined);
  });

  it('decorates the reply-token path too — follow-webhook welcomes carry tracked links', async () => {
    autoTrackMocks.decorateForFriendPush.mockResolvedValue({
      messageType: 'text',
      content: 'welcome!&f=friend-1',
    });
    const replyClient = { replyMessage: vi.fn().mockResolvedValue({}) };
    const { db } = makeDb();
    const sent = await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
      reply: { client: replyClient, replyToken: 'rt-1' },
    });
    expect(sent).toBe(true);
    expect(replyClient.replyMessage).toHaveBeenCalledWith('rt-1', [
      { type: 'text', text: 'welcome!&f=friend-1' },
    ]);
  });
});

describe('on_reach_tag', () => {
  it('attaches the reach tag after advancing', async () => {
    dbMocks.getStepsForDelivery.mockResolvedValue({
      ...PINNED_SOURCE,
      steps: [{ ...PINNED1, on_reach_tag_id: 'tag-9' }, PINNED2],
    });
    const { db } = makeDb();
    await pushImmediateFirstStep(db, 'friend-1', 'scn-1', ctx, {
      enrollment: { id: 'fs-1', current_step_order: 0 },
    });
    expect(dbMocks.addTagToFriend).toHaveBeenCalledWith(db, 'friend-1', 'tag-9', { onlyIf: { sql: 'tag', binds: ['scn-1', 'tag-9'] } });
  });
});
