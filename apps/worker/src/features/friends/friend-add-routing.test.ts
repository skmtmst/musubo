import { describe, expect, test } from 'vitest';
import {
  applyFriendAddRouting,
  classifyFriend,
  normalizeRouting,
  previewFriendAddRoutingDefinition,
  saveFriendAddRouting,
} from './friend-add-routing.js';
import { createTestD1, insertFriend } from '../../test-utils/d1-sqlite.js';
import { FRIEND_ADD_ROUTING_DEFAULT } from '@line-crm/shared';
import { publishScenarioVersion } from '@line-crm/db';

describe('classifyFriend', () => {
  test('ブロックしたことが無ければ「はじめて」', () => {
    expect(classifyFriend({ id: 'f1', unfollow_count: 0 }, 'unfollow_count_zero')).toBe('first_time');
  });

  test('ブロック解除は「以前から」', () => {
    expect(classifyFriend({ id: 'f1', unfollow_count: 1 }, 'unfollow_count_zero')).toBe('returning');
    expect(classifyFriend({ id: 'f1', unfollow_count: 5 }, 'unfollow_count_zero')).toBe('returning');
  });

  test('unfollow_count が無い（古い行）は「はじめて」に倒す', () => {
    // ここを returning に倒すと、新しい友だちに welcome が届かなくなる。
    expect(classifyFriend({ id: 'f1' }, 'unfollow_count_zero')).toBe('first_time');
    expect(classifyFriend({ id: 'f1', unfollow_count: null }, 'unfollow_count_zero')).toBe('first_time');
  });

  test('初回フォロー日での判定も選べる', () => {
    expect(classifyFriend({ id: 'f1', first_followed_at: null }, 'first_followed_at_missing')).toBe('first_time');
    expect(
      classifyFriend({ id: 'f1', first_followed_at: '2026-01-01T00:00:00+09:00' }, 'first_followed_at_missing'),
    ).toBe('returning');
  });

  test('初回フォロー日での判定は、この環境では全員が「以前から」になる', () => {
    // マイグレーション 065 が既存の行すべてに初回フォロー日を埋めたため。
    // 画面でも注意書きを出している。挙動としてこうなることを固定しておく。
    const filled = { id: 'f1', unfollow_count: 0, first_followed_at: '2026-01-01T00:00:00+09:00' };
    expect(classifyFriend(filled, 'first_followed_at_missing')).toBe('returning');
    expect(classifyFriend(filled, 'unfollow_count_zero')).toBe('first_time');
  });
});

describe('previewFriendAddRoutingDefinition', () => {
  test('本番と同じ初回判定で送信先と操作数だけを返す', () => {
    const routing = normalizeRouting({
      firstTime: {
        scenarioId: 'scenario-first',
        actions: [{ kind: 'mile', amount: 100 }],
      },
    });

    expect(previewFriendAddRoutingDefinition(routing, { id: 'friend-1', unfollow_count: 0 }))
      .toEqual({
        kind: 'first_time',
        scenarioId: 'scenario-first',
        suppressed: false,
        actionCount: 1,
      });
  });

  test('再追加を配信しない設定は、配信だけを止めて操作数を残す', () => {
    const routing = normalizeRouting({
      returning: {
        mode: 'none',
        actions: [{ kind: 'mile', amount: 50 }],
      },
    });

    expect(previewFriendAddRoutingDefinition(routing, { id: 'friend-2', unfollow_count: 1 }))
      .toEqual({
        kind: 'returning',
        scenarioId: null,
        suppressed: true,
        actionCount: 1,
      });
  });
});

describe('の流入経路別ルール', () => {
  async function setupRule(routeIds: string[], options: {
    allRoutes?: boolean; fallback?: boolean; scenarioId?: string | null; priority?: number; actions?: unknown[];
  } = {}) {
    const { db, raw } = createTestD1()
    raw.prepare(`INSERT INTO line_accounts (id, name, channel_id, channel_secret, channel_access_token)
                 VALUES ('acc-v6', 'テスト', 'c', 's', 't')`).run()
    insertFriend(raw, 'friend-v6', { line_account_id: 'acc-v6', unfollow_count: 0 })
    raw.prepare(`INSERT INTO scenarios (id, name, trigger_type, is_active, line_account_id)
                 VALUES ('scenario-v6', 'ようこそ', 'friend_add', 1, 'acc-v6')`).run()
    // 実行時は設定が指す友だち追加URLの持ち物も確かめるので、実データを置く。
    for (const [index, routeId] of routeIds.entries()) {
      raw.prepare(`INSERT OR IGNORE INTO entry_routes (id, name, ref_code, is_active, line_account_id)
                   VALUES (?, ?, ?, 1, 'acc-v6')`).run(routeId, routeId, `REF-${index}-${routeId}`)
    }
    // 参加には明示公開が要る（351）。
    await publishScenarioVersion(db, 'scenario-v6', { staffId: null, idempotencyKey: 'routing-v6' })
    const ruleId = options.fallback ? 'rule-fallback' : 'rule-route'
    const versionId = `${ruleId}-v1`
    raw.prepare(`INSERT INTO friend_add_rules
      (id, line_account_id, friend_kind, name, priority, is_unknown_route_fallback, status, current_version_id)
      VALUES (?, 'acc-v6', 'first_time', ?, ?, ?, 'published', ?)`).run(
      ruleId, ruleId, options.priority ?? 1, options.fallback ? 1 : 0, versionId,
    )
    raw.prepare(`INSERT INTO friend_add_rule_versions
      (id, rule_id, version_number, definition_snapshot, status)
      VALUES (?, ?, 1, ?, 'published')`).run(versionId, ruleId, JSON.stringify({
      routeIds,
      allRoutes: options.allRoutes,
      scenarioId: options.scenarioId === undefined ? 'scenario-v6' : options.scenarioId,
      messageType: 'scenario', messageText: '', timing: 'scenario', actions: options.actions ?? [],
      friendCondition: '', activeFrom: null, activeUntil: null,
    }))
    return { db, raw, ruleId, versionId }
  }

  test('確定した友だち追加URLに合う公開版を1件だけ選ぶ', async () => {
    const { db, ruleId, versionId } = await setupRule(['route-known'])
    const result = await applyFriendAddRouting(
      db, 'acc-v6', { id: 'friend-v6', unfollow_count: 0 }, undefined, { entryRouteId: 'route-known' },
    )
    expect(result).toMatchObject({ routed: true, ruleId, ruleVersionId: versionId, suppressed: false })
    expect(result.enrollments).toHaveLength(1)
  })

  test.each([null, 'route-known'])('全経路の公開版は経路 %s で1件だけ選ばれる', async (entryRouteId) => {
    const { db, raw, ruleId } = await setupRule([], { allRoutes: true })
    const result = await applyFriendAddRouting(
      db, 'acc-v6', { id: 'friend-v6', unfollow_count: 0 }, undefined, { entryRouteId },
    )
    expect(result).toMatchObject({ routed: true, ruleId, suppressed: false })
    expect(result.enrollments).toHaveLength(1)
    expect(raw.prepare('SELECT COUNT(*) AS count FROM friend_scenarios').get()).toEqual({ count: 1 })
  })

  test('全経路と個別の経路が重なっても優先順位で1件を選び、条件不一致では受け皿へ落ちない', async () => {
    const { db, raw, versionId } = await setupRule(['route-known'], { priority: 2 })
    raw.prepare(`INSERT INTO friend_add_rules
      (id, line_account_id, friend_kind, name, priority, status, current_version_id)
      VALUES ('rule-all', 'acc-v6', 'first_time', '全経路', 3, 'published', 'version-all')`).run()
    const source = (raw.prepare('SELECT definition_snapshot FROM friend_add_rule_versions WHERE id=?').get(versionId) as { definition_snapshot: string }).definition_snapshot
    const all = { ...JSON.parse(source), allRoutes: true, routeIds: [], messageType: 'text', messageText: '全経路' }
    raw.prepare(`INSERT INTO friend_add_rule_versions
      (id, rule_id, version_number, definition_snapshot, status)
      VALUES ('version-all', 'rule-all', 1, ?, 'published')`).run(JSON.stringify(all))
    const friend = { id: 'friend-v6', unfollow_count: 0 }
    const first = await applyFriendAddRouting(db, 'acc-v6', friend, undefined, { entryRouteId: 'route-known' })
    expect(first.ruleId).toBe('rule-route')
    const ordinary = await applyFriendAddRouting(db, 'acc-v6', friend, undefined, { entryRouteId: null })
    expect(ordinary).toMatchObject({ ruleId: 'rule-all', messageText: '全経路', suppressed: false })
    raw.prepare("UPDATE friend_add_rules SET priority=1 WHERE id='rule-all'").run()
    const second = await applyFriendAddRouting(db, 'acc-v6', friend, undefined, { entryRouteId: 'route-known' })
    expect(second).toMatchObject({ ruleId: 'rule-all', enrollments: [] })
    raw.prepare("UPDATE friend_add_rule_versions SET status='retired' WHERE id='version-all'").run()
    raw.prepare(`INSERT INTO friend_add_rule_versions
      (id, rule_id, version_number, definition_snapshot, status)
      VALUES ('version-all-2', 'rule-all', 2, ?, 'published')`).run(
      JSON.stringify({ ...all, friendCondition: '古い読めない条件' }),
    )
    raw.prepare("UPDATE friend_add_rules SET current_version_id='version-all-2' WHERE id='rule-all'").run()
    const stopped = await applyFriendAddRouting(db, 'acc-v6', friend, undefined, { entryRouteId: null })
    expect(stopped).toMatchObject({ ruleId: 'rule-all', suppressed: true, enrollments: [] })
  })

  test('経路を確定できないときは削除できない受け皿を選び、未設定なら安全に抑止する', async () => {
    const { db, ruleId, versionId } = await setupRule([], { fallback: true, scenarioId: null, priority: 9999 })
    const result = await applyFriendAddRouting(
      db, 'acc-v6', { id: 'friend-v6', unfollow_count: 0 }, undefined, { entryRouteId: null },
    )
    expect(result).toMatchObject({ routed: true, ruleId, ruleVersionId: versionId, suppressed: true })
    expect(result.enrollments).toEqual([])
  })

  test('本番振り分けは全処理を固定IDで記録し、失敗本文を保存せずWebhook再送でも成功済みを動かさない', async () => {
    const { db, raw, versionId } = await setupRule(['route-actions'], {
      actions: [
        { type: 'add_tag', targetId: 'tag-ok' },
        { type: 'add_tag', targetId: 'tag-fail' },
      ],
    })
    raw.prepare(
      `INSERT INTO tags (id, name, line_account_id)
       VALUES ('tag-ok', '成功', 'acc-v6'), ('tag-fail', '失敗', 'acc-v6')`,
    ).run()
    raw.prepare(
      `CREATE TRIGGER fail_friend_add_tag BEFORE INSERT ON friend_tags
       WHEN NEW.tag_id = 'tag-fail'
       BEGIN SELECT RAISE(FAIL, 'secret customer value'); END`,
    ).run()
    raw.prepare(
      `INSERT INTO friend_add_events
        (id, line_account_id, friend_id, webhook_event_id, friend_kind,
         attribution_status, routing_status, occurred_at)
       VALUES ('run-actions', 'acc-v6', 'friend-v6', 'webhook-actions', 'first_time',
               'captured', 'pending', '2026-09-16T10:00:00.000')`,
    ).run()

    const first = await applyFriendAddRouting(
      db, 'acc-v6', { id: 'friend-v6', unfollow_count: 0 }, undefined,
      { eventId: 'run-actions', entryRouteId: 'route-actions' },
    )
    expect(first).toMatchObject({ actionFailureCount: 1, ruleVersionId: versionId })
    expect(raw.prepare(
      `SELECT action_stable_id, action_type, status, attempt_count, last_error_code
         FROM friend_add_action_runs WHERE event_id = 'run-actions' ORDER BY action_stable_id`,
    ).all()).toEqual([
      { action_stable_id: `${versionId}:0`, action_type: 'tag', status: 'completed', attempt_count: 1, last_error_code: null },
      { action_stable_id: `${versionId}:1`, action_type: 'tag', status: 'failed', attempt_count: 1, last_error_code: 'action_failed' },
    ])
    expect(JSON.stringify(raw.prepare(
      `SELECT last_error_code FROM friend_add_action_runs WHERE event_id = 'run-actions'`,
    ).all())).not.toContain('secret customer value')

    const replay = await applyFriendAddRouting(
      db, 'acc-v6', { id: 'friend-v6', unfollow_count: 0 }, undefined,
      { eventId: 'run-actions', entryRouteId: 'route-actions' },
    )
    expect(replay.actionFailureCount).toBe(1)
    expect(raw.prepare(
      `SELECT action_stable_id, attempt_count FROM friend_add_action_runs
        WHERE event_id = 'run-actions' ORDER BY action_stable_id`,
    ).all()).toEqual([
      { action_stable_id: `${versionId}:0`, attempt_count: 1 },
      { action_stable_id: `${versionId}:1`, attempt_count: 1 },
    ])
    expect(raw.prepare(`SELECT tag_id FROM friend_tags WHERE friend_id = 'friend-v6'`).all())
      .toEqual([{ tag_id: 'tag-ok' }])
  })
})

describe('normalizeRouting', () => {
  test('空の入力は既定に落ちる', () => {
    expect(normalizeRouting({})).toEqual(FRIEND_ADD_ROUTING_DEFAULT);
    expect(normalizeRouting(null)).toEqual(FRIEND_ADD_ROUTING_DEFAULT);
    expect(normalizeRouting('こわれた')).toEqual(FRIEND_ADD_ROUTING_DEFAULT);
  });

  test('既定の returning.mode は same（いままでの挙動を変えない）', () => {
    // none にすると、設定していないアカウントで配信が止まる。
    expect(FRIEND_ADD_ROUTING_DEFAULT.returning.mode).toBe('same');
  });

  test('知らない値は既定に倒す', () => {
    const out = normalizeRouting({
      firstTime: { timing: 'あした' },
      returning: { mode: 'なんとなく', startPosition: '途中から' },
      criteria: { firstTime: 'かんで判断' },
    });
    expect(out.firstTime.timing).toBe('immediate');
    expect(out.returning.mode).toBe('same');
    expect(out.returning.startPosition).toBe('beginning');
    expect(out.criteria.firstTime).toBe('unfollow_count_zero');
  });

  test('正しい値は残る', () => {
    const out = normalizeRouting({
      firstTime: { scenarioId: 's1', timing: 'scenario', actions: [{ kind: 'tag', tagId: 't1' }] },
      returning: { scenarioId: 's2', mode: 'other', startPosition: 'resume', actions: [{ kind: 'mile', amount: 100 }] },
      criteria: { firstTime: 'first_followed_at_missing' },
    });
    // 古い形（tag）は、読むときに新しい形（row）へ直す。保存済みの設定を
    // 読めなくすると「設定が消えた」ことになるので、消さずに直す。
    expect(out.firstTime).toEqual({
      scenarioId: 's1',
      timing: 'scenario',
      actions: [{ kind: 'row', actionType: 'tag', config: { op: 'add', tagIds: ['t1'] } }],
    });
    expect(out.returning).toEqual({
      scenarioId: 's2',
      mode: 'other',
      startPosition: 'resume',
      actions: [{ kind: 'mile', amount: 100 }],
    });
    expect(out.criteria.firstTime).toBe('first_followed_at_missing');
  });

  test('壊れた「あわせて実行すること」は落とす', () => {
    const out = normalizeRouting({
      firstTime: {
        actions: [
          { kind: 'tag' }, // tagId が無い
          { kind: 'tag', tagId: '' }, // 空
          { kind: 'mile', amount: 0 }, // 0マイル
          { kind: 'mile', amount: -5 }, // マイナス
          { kind: '知らない種別', foo: 1 },
          'ただの文字列',
          null,
          { kind: 'tag', tagId: 't-ok' }, // これだけ残る
        ],
      },
    });
    expect(out.firstTime.actions).toEqual([
      { kind: 'row', actionType: 'tag', config: { op: 'add', tagIds: ['t-ok'] } },
    ]);
  });

  test('マイルの端数は切り捨てる', () => {
    const out = normalizeRouting({ firstTime: { actions: [{ kind: 'mile', amount: 10.7 }] } });
    expect(out.firstTime.actions).toEqual([{ kind: 'mile', amount: 10 }]);
  });

  test('空文字のシナリオIDは null（未設定）にする', () => {
    // '' のまま通すと「決めた」と誤って扱われ、全部流す経路に落ちない。
    expect(normalizeRouting({ firstTime: { scenarioId: '' } }).firstTime.scenarioId).toBeNull();
  });
});

/** ブロック中の paused 購読は部分 UNIQUE により新規登録できないため、解除後は再開を明示する。はじめての人と同じ配信を選んだ場合にも、この再開が効くことを確かめる。 */
describe('ブロックを解除した人への配信', () => {
  async function setup(mode: 'same' | 'other', startPosition: 'resume' | 'beginning') {
    const { db, raw } = createTestD1()
    raw.prepare(`INSERT INTO line_accounts (id, name, channel_id, channel_secret, channel_access_token)
                 VALUES ('acc-1', 'テスト', 'c', 's', 't')`).run()
    insertFriend(raw, 'f-back', { line_account_id: 'acc-1', unfollow_count: 1 })
    raw.prepare(`INSERT INTO scenarios (id, name, trigger_type, is_active, line_account_id)
                 VALUES ('sc-1', 'ようこそ', 'friend_add', 1, 'acc-1')`).run()
    raw.prepare(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content)
                 VALUES ('st-1','sc-1',0,0,'text','1通目'), ('st-2','sc-1',1,60,'text','2通目')`).run()
    // 参加には明示公開が要る（351）。止まった購読は移行後の姿（版付き）で置く。
    const published = await publishScenarioVersion(db, 'sc-1', { staffId: null, idempotencyKey: 'routing-resume' })
    // 1通目まで読んだところでブロックされ、購読が止まっている。
    raw.prepare(`INSERT INTO friend_scenarios (id, friend_id, scenario_id, current_step_order, status, started_at, updated_at, published_version_id)
                 VALUES ('fs-1','f-back','sc-1',0,'paused','2026-01-01T00:00:00.000','2026-01-01T00:00:00.000', ?)`).run(published.id)

    await saveFriendAddRouting(db, 'acc-1', {
      ...FRIEND_ADD_ROUTING_DEFAULT,
      firstTime: { ...FRIEND_ADD_ROUTING_DEFAULT.firstTime, scenarioId: 'sc-1' },
      returning: {
        ...FRIEND_ADD_ROUTING_DEFAULT.returning,
        mode,
        scenarioId: mode === 'other' ? 'sc-1' : null,
        startPosition,
      },
    })
    return { db, raw }
  }

  test('「同じもの」＋「前回読んだところから」で、止まった購読が動き出す', async () => {
    const { db, raw } = await setup('same', 'resume')
    const result = await applyFriendAddRouting(db, 'acc-1', { id: 'f-back', unfollow_count: 1 })

    expect(result.kind).toBe('returning')
    expect(result.enrollments).toHaveLength(1)
    expect(result.enrollments[0].resumed).toBe(true)

    const rows = raw.prepare(`SELECT status, current_step_order FROM friend_scenarios WHERE friend_id = 'f-back'`)
      .all() as Array<{ status: string; current_step_order: number }>
    // 増やさずに、元の行が動く。1通目は送り直さない。
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('active')
    expect(rows[0].current_step_order).toBe(0)
  })

  test('「別のシナリオ」でも、これまでどおり動く', async () => {
    const { db } = await setup('other', 'resume')
    const result = await applyFriendAddRouting(db, 'acc-1', { id: 'f-back', unfollow_count: 1 })
    expect(result.enrollments[0]?.resumed).toBe(true)
  })

  test('「最初から」を選んでいれば、止まったままにする（選んだとおりにふるまう）', async () => {
    // ここで勝手に再開すると、設定した人の指定を無視することになる。
    // 何も起きないことは、画面の説明文で先に伝える。
    const { db, raw } = await setup('same', 'beginning')
    const result = await applyFriendAddRouting(db, 'acc-1', { id: 'f-back', unfollow_count: 1 })
    expect(result.enrollments).toHaveLength(0)

    const row = raw.prepare(`SELECT status FROM friend_scenarios WHERE friend_id = 'f-back'`)
      .get() as { status: string }
    expect(row.status).toBe('paused')
  })
})

/*
 * 友だち追加のタグ・フォルダ操作はシナリオと同じ部品を使い、入口ごとに対応操作が食い違わないことを確かめる。
 */
describe('シナリオと同じアクション', () => {
  test('新しい形をそのまま読む', () => {
    const out = normalizeRouting({
      firstTime: {
        actions: [
          { kind: 'row', actionType: 'support_mark', config: { markId: 'm1' } },
          { kind: 'row', actionType: 'friend_field', config: { fieldId: 'f1', op: 'set', value: 'x' } },
        ],
      },
    });
    expect(out.firstTime.actions).toHaveLength(2);
    expect(out.firstTime.actions[0]).toMatchObject({ kind: 'row', actionType: 'support_mark' });
  });

  test('知らない種別は落とす', () => {
    const out = normalizeRouting({
      firstTime: { actions: [{ kind: 'row', actionType: '知らない', config: {} }] },
    });
    expect(out.firstTime.actions).toEqual([]);
  });

  test('マイルは残す（シナリオ側に無いため）', () => {
    const out = normalizeRouting({ firstTime: { actions: [{ kind: 'mile', amount: 100 }] } });
    expect(out.firstTime.actions).toEqual([{ kind: 'mile', amount: 100 }]);
  });
});

/*
 * 書きかけの設定が、いちばん困る結果にならないか。
 *
 * この画面は「以前からのお客さまに『はじめまして』を届けない」ために
 * ある。②で「別のシナリオを配信する」を選んでシナリオを選び忘れると、
 * 従来の経路（有効な友だち追加シナリオを全部流す）に落ちて、
 * **止めたかったものが全部届く**。設定した人の意図と正反対になる。
 */
describe('書きかけの設定', () => {
  async function setup(returning: { mode: 'other' | 'same'; scenarioId: string | null }) {
    const { db, raw } = createTestD1()
    raw.prepare(`INSERT INTO line_accounts (id, name, channel_id, channel_secret, channel_access_token)
                 VALUES ('acc-1', 'テスト', 'c', 's', 't')`).run()
    insertFriend(raw, 'f-back', { line_account_id: 'acc-1', unfollow_count: 1 })
    raw.prepare(`INSERT INTO scenarios (id, name, trigger_type, is_active, line_account_id)
                 VALUES ('sc-1', 'ようこそ', 'friend_add', 1, 'acc-1')`).run()
    raw.prepare(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content)
                 VALUES ('st-1','sc-1',0,0,'text','1通目')`).run()
    // 参加には明示公開が要る（351）。
    await publishScenarioVersion(db, 'sc-1', { staffId: null, idempotencyKey: 'routing-draft' })

    await saveFriendAddRouting(db, 'acc-1', {
      ...FRIEND_ADD_ROUTING_DEFAULT,
      firstTime: { ...FRIEND_ADD_ROUTING_DEFAULT.firstTime, scenarioId: 'sc-1' },
      returning: { ...FRIEND_ADD_ROUTING_DEFAULT.returning, ...returning },
    })
    return { db, raw }
  }

  test('「別のシナリオ」でシナリオ未選択なら、送らないほうへ倒す', async () => {
    // ここで routed:false を返すと、呼び出し側が「設定なし」と解釈して
    // 有効な友だち追加シナリオを全部流す。止めたかったものが全部届く。
    const { db } = await setup({ mode: 'other', scenarioId: null })
    const result = await applyFriendAddRouting(db, 'acc-1', { id: 'f-back', unfollow_count: 1 })

    expect(result.routed).toBe(true)
    expect(result.suppressed).toBe(true)
    expect(result.enrollments).toHaveLength(0)
  })

  test('「同じもの」なら、①のシナリオを使う（未選択ではない）', async () => {
    const { db } = await setup({ mode: 'same', scenarioId: null })
    const result = await applyFriendAddRouting(db, 'acc-1', { id: 'f-back', unfollow_count: 1 })
    expect(result.enrollments).toHaveLength(1)
    expect(result.suppressed).toBe(false)
  })

  test('①でシナリオを決めていないのは、これまでどおり全部流す', async () => {
    // こちらは意図した設定。画面にも「決めていない（有効なシナリオを
    // 全部流す）」と書いてある。挙動を変えない。
    const { db, raw } = createTestD1()
    raw.prepare(`INSERT INTO line_accounts (id, name, channel_id, channel_secret, channel_access_token)
                 VALUES ('acc-1', 'テスト', 'c', 's', 't')`).run()
    insertFriend(raw, 'f-new', { line_account_id: 'acc-1', unfollow_count: 0 })
    await saveFriendAddRouting(db, 'acc-1', {
      ...FRIEND_ADD_ROUTING_DEFAULT,
      firstTime: { ...FRIEND_ADD_ROUTING_DEFAULT.firstTime, scenarioId: null },
    })
    const result = await applyFriendAddRouting(db, 'acc-1', { id: 'f-new', unfollow_count: 0 })
    expect(result.routed).toBe(false)
  })
})
