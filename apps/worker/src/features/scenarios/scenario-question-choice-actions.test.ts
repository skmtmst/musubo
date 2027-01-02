import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTemplate, publishTemplate, createScenario, createScenarioStep, enrollFriendInScenario, getScenarioPublishedVersion, publishScenarioVersion } from '@line-crm/db'
import { createTestD1, insertFriend, type SqliteD1 } from '../../test-utils/d1-sqlite.js'
import { handleQuestionAnswer, registerLegacyQuestionAnswers, resumeQuestionAnswer } from './scenario-question-answer.js'
import { parseQuestion, buildQuestionMessages, type ScenarioQuestion } from './scenario-question.js'
import { prepareQuestionActions, questionRuntimeRow } from '../../services/question-choice-actions.js'
const dispatch = vi.hoisted(() => vi.fn(async () => ({ accepted: 1, pending: 0, failed: 0, excluded: 0, duplicate: 0 })))
vi.mock('../../services/operator-notification-dispatch.js', () => ({ dispatchOperatorRule: dispatch, ruleChannels: () => ['dashboard'] }))
let store: SqliteD1
const client = { pushMessage: vi.fn(async () => ({})), replyMessage: vi.fn(async () => ({})) }
afterEach(() => { store?.raw.close(); vi.clearAllMocks() })
async function seed() {
  store = createTestD1()
  store.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','ca','店','token','secret'),('other','co','別の店','token','secret');
    INSERT INTO tags(id,name,line_account_id,created_at) VALUES('first','前','a','2026-12-09'),('last','後','a','2026-12-09');
    INSERT INTO notification_rules(id,name,event_type,conditions,channels,line_account_id,is_active,version) VALUES('r','担当者','message_received','{}','["dashboard"]','a',1,2);`)
  insertFriend(store.raw, 'f', { line_user_id: 'Uf', line_account_id: 'a' })
  const scenario = await createScenario(store.db, { name: '質問', triggerType: 'manual' })
  store.raw.prepare('UPDATE scenarios SET line_account_id=? WHERE id=?').run('a', scenario.id)
  const step = await createScenarioStep(store.db, { scenarioId: scenario.id, stepOrder: 0, messageType: 'text', messageContent: '質問' })
  return { scenario, step }
}
function actionsQuestion(): ScenarioQuestion {
  return { text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: [
    { actionType: 'notify_staff', config: { notificationRuleId: 'r', notificationRuleVersion: 2, message: '回答を確認してください' }, onFailure: 'stop' },
    { actionType: 'tag', config: { op: 'add', tagIds: ['first'] }, onFailure: 'stop' },
    { actionType: 'tag', config: { op: 'add', tagIds: ['last'] }, onFailure: 'continue' },
  ] }] }
}
async function publish(question: ScenarioQuestion, beforePublish?: (scenarioId: string, stepId: string) => void) {
  const seeded = await seed()
  expect(await prepareQuestionActions(store.db, question, 'a')).toBeNull()
  store.raw.prepare('UPDATE scenario_steps SET question_json=? WHERE id=?').run(JSON.stringify(question), seeded.step.id)
  beforePublish?.(seeded.scenario.id, seeded.step.id)
  await publishScenarioVersion(store.db, seeded.scenario.id, { staffId: null, idempotencyKey: 'question-action-v1' })
  await enrollFriendInScenario(store.db, 'f', seeded.scenario.id)
  const version = (await getScenarioPublishedVersion(store.db, seeded.scenario.id))!
  return { ...seeded, versionStepId: `${version.id}:0` }
}
const friend = { id: 'f', line_user_id: 'Uf' }
const tags = () => store.raw.prepare('SELECT tag_id FROM friend_tags WHERE friend_id=? ORDER BY tag_id').all('f')
describe('質問の複数の共通アクション', () => {
  it('保存する処理の形・通知先の版・所属を検査する', async () => {
    await seed()
    const question = actionsQuestion()
    expect(await prepareQuestionActions(store.db, question, 'a')).toBeNull()
    store.raw.exec("UPDATE tags SET line_account_id='other' WHERE id='last'")
    expect(await prepareQuestionActions(store.db, question, 'a')).toContain('別のLINEアカウント')
    question.choices[0].actions![0].config.notificationRuleVersion = 1
    expect(await prepareQuestionActions(store.db, question, 'a')).toContain('設定が変わりました')
    expect(parseQuestion(JSON.stringify({ ...question, choices: [{ label: 'はい', behavior: 'action', actions: [{ actionType: 'unknown', config: {} }] }] }))).toBeNull()
  })
  it('公開時の処理を順番に1回実行し、後から下書きを直しても変わらない', async () => {
    const q = actionsQuestion()
    q.choices[0].actions!.push({ actionType: 'tag', config: { op: 'remove', tagIds: ['first'] }, onFailure: 'stop' })
    const hit = await publish(q)
    store.raw.prepare('UPDATE scenario_steps SET question_json=? WHERE id=?').run(JSON.stringify({ ...q, choices: [{ label: '変更', behavior: 'none' }] }), hit.step.id)
    const input = { kind: 'version' as const, stepId: hit.versionStepId, choiceIndex: 0, lineAccountId: 'a' }
    expect(await handleQuestionAnswer(store.db, client as never, friend, input, 'reply')).toMatchObject({ handled: true, repeat: false })
    expect(tags()).toEqual([{ tag_id: 'last' }])
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(await handleQuestionAnswer(store.db, client as never, friend, input, 'reply2')).toMatchObject({ repeat: true })
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(tags()).toEqual([{ tag_id: 'last' }])
    expect(JSON.stringify(buildQuestionMessages(q, { kind: 'version', stepId: hit.versionStepId }))).toContain('sq:2:')
  })
  it.each(['選択肢の処理', '回答した時の処理'])('回答した人への返事は、フォローの記録が古くても止めない（%s）', async (place) => {
    const send = { actionType: 'send_message' as const, config: { content: '受付しました' }, onFailure: 'stop' as const }
    const inChoice = place === '選択肢の処理'
    const hit = await publish({ text: '選んでください', tapMode: 'single', choices: [inChoice
      ? { label: 'はい', behavior: 'action', actions: [send] } : { label: 'はい', behavior: 'none' }] }, inChoice ? undefined : (scenarioId, stepId) => {
      store.raw.prepare(`INSERT INTO scenario_actions(id,scenario_id,hook,step_id,choice_index,sort_order,action_type,config_json,created_at)
        VALUES('act',?,'choice_selected',?,0,0,'send_message',?,'2026-12-09')`).run(scenarioId, stepId, JSON.stringify(send.config))
    })
    store.raw.exec("UPDATE friends SET is_following=0,last_unfollowed_at='2026-12-23T13:00:00.000+09:00' WHERE id='f'")
    await handleQuestionAnswer(store.db, client as never, friend, { kind: 'version', stepId: hit.versionStepId, choiceIndex: 0, lineAccountId: 'a' }, 'reply')
    expect(JSON.stringify([...client.pushMessage.mock.calls, ...client.replyMessage.mock.calls])).toContain('受付しました')
  })
  it.each([['押した後にブロック', 60_000, false], ['ブロックした後に押した', -60_000, true]] as const)('回答の処理をやり直す時は、押した時刻とブロックの時刻を比べる（%s）', async (_label, offset, sent) => {
    const hit = await publish({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: [
      { actionType: 'tag', config: { op: 'add', tagIds: ['first'] }, onFailure: 'stop' },
      { actionType: 'send_message', config: { content: '受付しました' }, onFailure: 'stop' },
    ] }] })
    store.raw.exec("UPDATE tags SET line_account_id='other' WHERE id='first'")
    await handleQuestionAnswer(store.db, client as never, friend, { kind: 'version', stepId: hit.versionStepId, choiceIndex: 0, lineAccountId: 'a' }, 'reply')
    store.raw.exec("UPDATE tags SET line_account_id='a' WHERE id='first'")
    const root = store.raw.prepare("SELECT scope_id,subject_id,created_at FROM workflow_steps WHERE process_kind='question_answer' AND step_key='__run'").get() as { scope_id: string; subject_id: string; created_at: number }
    store.raw.prepare("UPDATE workflow_steps SET created_at=created_at-3600000 WHERE step_key='__run'").run()
    store.raw.prepare("UPDATE friends SET is_following=0,last_unfollowed_at=? WHERE id='f'").run(new Date(root.created_at - 3_600_000 + offset).toISOString())
    await resumeQuestionAnswer(store.db, { scopeId: root.scope_id, executionId: root.subject_id, actorId: 'owner', reason: '再開', lineClient: client as never })
    expect(tags()).toEqual([{ tag_id: 'first' }])
    expect(client.pushMessage).toHaveBeenCalledTimes(sent ? 1 : 0)
  })
  it.each([['押した後にブロック', '2026-12-01T10:00:00.000+09:00', 0], ['ブロックした後に押した', '2026-12-01T08:00:00.000+09:00', 1]] as const)('工程の記録が無い昔の回答も、押した時刻とブロックの時刻を比べる（%s）', async (_label, blockedAt, sent) => {
    const hit = await publish({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: [
      { actionType: 'send_message', config: { content: '受付しました' }, onFailure: 'stop' },
    ] }] })
    store.raw.prepare(`INSERT INTO messages_log(id,friend_id,direction,message_type,content,scenario_step_id,source,line_account_id,created_at,line_event_at)
      VALUES('old','f','incoming','text',?,?,'postback','a','2026-12-01T09:00:05.000','2026-12-01T09:00:00.000+09:00')`).run(`sq:2:${hit.versionStepId}:0`, hit.step.id)
    store.raw.prepare("UPDATE friends SET is_following=0,last_unfollowed_at=? WHERE id='f'").run(blockedAt)
    await registerLegacyQuestionAnswers(store.db, hit.scenario.id, async () => true)
    const root = store.raw.prepare("SELECT scope_id,subject_id FROM workflow_steps WHERE process_kind='question_answer' AND step_key='__run'").get() as { scope_id: string; subject_id: string }
    await resumeQuestionAnswer(store.db, { scopeId: root.scope_id, executionId: root.subject_id, actorId: 'owner', reason: '確認した', lineClient: client as never,
      confirmedChoiceIndex: 0, confirmedCompletedSteps: [] })
    expect(client.pushMessage).toHaveBeenCalledTimes(sent)
  })
  it('停止を選んだ処理が失敗したら後を止め、再開で成功済みを繰り返さない', async () => {
    const hit = await publish(actionsQuestion())
    store.raw.exec("UPDATE tags SET line_account_id='other' WHERE id='first'")
    await handleQuestionAnswer(store.db, client as never, friend, { kind: 'version', stepId: hit.versionStepId, choiceIndex: 0, lineAccountId: 'a' }, 'reply')
    expect(tags()).toEqual([])
    expect(dispatch).toHaveBeenCalledTimes(1)
    const run = store.raw.prepare("SELECT subject_id,status FROM workflow_steps WHERE process_kind='question_answer' AND step_key='__run'").get() as { subject_id: string; status: string }
    expect(run.status).toBe('failed')
    store.raw.exec("UPDATE tags SET line_account_id='a' WHERE id='first'")
    await resumeQuestionAnswer(store.db, { scopeId: 'line:a', executionId: run.subject_id, actorId: 'owner', reason: '所属を確認して再開', lineClient: client as never })
    expect(tags()).toEqual([{ tag_id: 'first' }, { tag_id: 'last' }])
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
  it('続行を選んだ失敗は残し、後の処理を実行する', async () => {
    const q = actionsQuestion(); q.choices[0].actions![1].onFailure = 'continue'
    const hit = await publish(q)
    store.raw.exec("UPDATE tags SET line_account_id='other' WHERE id='first'")
    await handleQuestionAnswer(store.db, client as never, friend, { kind: 'version', stepId: hit.versionStepId, choiceIndex: 0, lineAccountId: 'a' }, 'reply')
    expect(tags()).toEqual([{ tag_id: 'last' }])
    expect(store.raw.prepare("SELECT status FROM workflow_steps WHERE step_key='choice-action:1'").get()).toMatchObject({ status: 'failed' })
  })
})

it('送るテンプレートの本文を保存時に固定し、後の公開版へすり替えない', async () => {
  await seed()
  const template = await createTemplate(store.db, { name: '案内', messageType: 'text', messageContent: '保存した時の案内', lineAccountId: 'a' })
  await publishTemplate(store.db, template.id, { expectedVersion: 0, expectedDraftRevision: 1, idempotencyKey: 'message-publish-1' })
  const q: ScenarioQuestion = { text: '質問', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: [
    { actionType: 'send_template', config: { templateId: template.id, _templateSnapshot: { content: '偽の本文', messageType: 'text' } }, onFailure: 'stop' },
  ] }] }
  expect(await prepareQuestionActions(store.db, q, 'a')).toBeNull()
  store.raw.prepare('UPDATE templates SET message_content=? WHERE id=?').run('新しい公開本文', template.id)
  expect(await prepareQuestionActions(store.db, q, 'a', false)).toBeNull()
  expect(JSON.parse(questionRuntimeRow(q.choices[0].actions![0], 'one', 'scenario').config_json)).toEqual({ messageType: 'text', content: '保存した時の案内' })
})

it.each([
  ['from_read', false], ['from_start', true], ['from_read', true],
] as const)('選択肢からシナリオを%sで開始し、控え=%sでも二重配信にしない', async (restart, rememberPrevious) => {
  const { scenario, step } = await seed();
  const next = await createScenario(store.db, { name: '移動先', triggerType: 'manual' });
  store.raw.prepare('UPDATE scenarios SET line_account_id=?,allow_concurrent=1 WHERE id IN (?,?)').run('a', scenario.id, next.id);
  await createScenarioStep(store.db, { scenarioId: next.id, stepOrder: 0, messageType: 'text', messageContent: '次の案内', delayMinutes: 10 });
  await publishScenarioVersion(store.db, next.id, { staffId: null, idempotencyKey: 'target' });
  const question: ScenarioQuestion = { text: '移動しますか', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: [
    { actionType: 'scenario', config: { op: 'start', scenarioId: next.id, restart, rememberPrevious }, onFailure: 'stop' },
  ] }] };
  expect(await prepareQuestionActions(store.db, question, 'a')).toBeNull();
  store.raw.prepare('UPDATE scenario_steps SET question_json=? WHERE id=?').run(JSON.stringify(question), step.id);
  await publishScenarioVersion(store.db, scenario.id, { staffId: null, idempotencyKey: 'source' });
  await enrollFriendInScenario(store.db, 'f', scenario.id);
  if (restart === 'from_read') {
    await enrollFriendInScenario(store.db, 'f', next.id);
    store.raw.prepare("UPDATE friend_scenarios SET status='paused' WHERE scenario_id=?").run(next.id);
  }
  const version = (await getScenarioPublishedVersion(store.db, scenario.id))!;
  const input = { kind: 'version' as const, stepId: `${version.id}:0`, choiceIndex: 0, lineAccountId: 'a' };
  expect(await handleQuestionAnswer(store.db, client as never, friend, input, 'reply')).toMatchObject({ handled: true });
  expect(store.raw.prepare('SELECT status FROM friend_scenarios WHERE scenario_id=?').get(next.id)).toEqual({ status: 'active' });
  if (rememberPrevious) expect(store.raw.prepare('SELECT status FROM friend_scenarios WHERE scenario_id=?').get(scenario.id)).toEqual({ status: 'paused' });
  const before = store.raw.prepare('SELECT id,status FROM friend_scenarios ORDER BY id').all();
  expect(await handleQuestionAnswer(store.db, client as never, friend, input, 'reply2')).toMatchObject({ repeat: true });
  expect(store.raw.prepare('SELECT id,status FROM friend_scenarios ORDER BY id').all()).toEqual(before);
});
