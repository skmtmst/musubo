import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HqBroadcastInput, HqInterpolationMapping } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { prepareHqBroadcast, preflightHqBroadcast, dispatchHqBroadcast, excludeHqBroadcastTargets, getHqBroadcastRun, readHqBroadcastResult, previewHqRetry, retryHqBroadcastTarget, classifyHqFailure } from './hq-broadcasts.js';
import { prepareBroadcastCommonVarSnapshot } from './common-var-snapshot.js';
import { broadcastWideContext } from '../features/broadcasts/broadcast-wide-context.js';
import { renderMessageContent } from './render-message.js';
import { validateQueuedHqDefinitionReferences } from './interpolation-definition-references.js';
import { renderMessageParts, assertMessagePartsResolved } from '../features/broadcasts/broadcast-message-set/index.js';
import { recipientBroadcastContext } from './recipient-broadcast-context.js';
import { expandSendCommonVars } from './interpolation-context.js';
import { canonicalDefinition } from './hq-templates/canonical-definition.js';
import { mappedScenarioDefinition, parseScenarioDefinition, planScenario, scenarioSnapshot } from './hq-templates/scenario.js';
import { parseDeliveryDefinition, validateDeliveryReferences } from './hq-templates/delivery.js';

vi.mock('./feature-enforcement.js', () => ({ featureJobCanRun: vi.fn(async () => true) }));
const tenant = '00000000-0000-4000-8000-000000000001';
const mapping: HqInterpolationMapping = { kind: 'common_var', sourceAccountId: 'a', sourceDefinitionId: 'var-a', sourceRevision: 1, sourceKey: 'source_word', targets: [
  { accountId: 'a', definitionId: 'var-a', revision: 1, key: 'source_word' },
  { accountId: 'b', definitionId: 'var-b', revision: 1, key: 'target_word' },
] };
const input: HqBroadcastInput = { requestId: 'request', title: 'お知らせ', messageType: 'text', messageContent: '{{var_ref:var-a:1:source_word}}', accountIds: ['a', 'b'], accountTagIds: [], excludedAccountIds: [], audience: { kind: 'all' }, scheduledAt: null, interpolationMappings: [mapping] };
let fixture: SqliteD1;
beforeEach(() => {
  fixture = createTestD1();
  fixture.raw.exec(`INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('owner','統括管理者','owner','unused','${tenant}');
    INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('a','店A','a','unused','unused','${tenant}'),('b','店B','b','unused','unused','${tenant}');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend-a','user-a','a'),('friend-b','user-b','b');
    INSERT INTO common_vars(id,line_account_id,name,var_key,value,status) VALUES('var-a','a','同じ名前','source_word','Aの固定値 {{name}}','active'),('var-b','b','同じ名前','target_word','Bの固定値','active');`);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('consumption') ? { totalUsage: 0 } : { type: 'limited', value: 1000 }))));
});
afterEach(() => { fixture.raw.close(); vi.unstubAllGlobals(); });

it('明示対応を保存・再読込し、各店のIDとキーで配信を準備する', async () => {
  const run = await prepareHqBroadcast(fixture.db, tenant, 'owner', input);
  expect(JSON.parse((await getHqBroadcastRun(fixture.db, tenant, run.id)).input_json).interpolationMappings).toEqual([mapping]);
  expect((await preflightHqBroadcast(fixture.db, run)).every(row => row.blockedReasons.length === 0)).toBe(true);
  const result = await dispatchHqBroadcast(fixture.db, run, 'owner', 1);
  expect(fixture.raw.prepare('SELECT line_account_id,message_content FROM broadcasts ORDER BY line_account_id').all()).toEqual([
    { line_account_id: 'a', message_content: '{{var_ref:var-a:1:source_word}}' },
    { line_account_id: 'b', message_content: '{{var_ref:var-b:1:target_word}}' },
  ]);
  expect(result.targets).toHaveLength(2);
  expect(vi.mocked(fetch).mock.calls.every(([url]) => String(url).includes('/quota'))).toBe(true);
});

it('未対応店の理由を返し、対象から除くと残りの店だけを準備する', async () => {
  const partial = { ...mapping, targets: mapping.targets.slice(0, 1) };
  const run = await prepareHqBroadcast(fixture.db, tenant, 'owner', { ...input, interpolationMappings: [partial] });
  const checked = await preflightHqBroadcast(fixture.db, run);
  expect(checked.find(row => row.accountId === 'a')?.blockedReasons).toEqual([]);
  expect(checked.find(row => row.accountId === 'b')?.blockedReasons.join(' ')).toContain('対応する差し込み項目がありません');
  await expect(dispatchHqBroadcast(fixture.db, run, 'owner', 1)).rejects.toMatchObject({ status: 409 });
  await excludeHqBroadcastTargets(fixture.db, run, 'owner', ['b'], 1);
  const ready = await getHqBroadcastRun(fixture.db, tenant, run.id);
  await dispatchHqBroadcast(fixture.db, ready, 'owner', ready.version);
  expect(fixture.raw.prepare('SELECT line_account_id FROM broadcasts').all()).toEqual([{ line_account_id: 'a' }]);
});

it('予約後に値と版が変わっても予約時の値を使い、停止・非公開化は拒否する', async () => {
  const run = await prepareHqBroadcast(fixture.db, tenant, 'owner', { ...input, scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
  await dispatchHqBroadcast(fixture.db, run, 'owner', 1);
  fixture.raw.exec("UPDATE common_vars SET value='更新後',version=2");
  const child = fixture.raw.prepare("SELECT * FROM broadcasts WHERE line_account_id='b'").get() as { id: string; line_account_id: string; message_content: string; common_var_snapshot: string };
  const snapshot = await prepareBroadcastCommonVarSnapshot(fixture.db, child, child.message_content);
  const wide = await broadcastWideContext(fixture.db, 'b', child.message_content, snapshot?.accounts.b.values, child.id);
  expect(renderMessageContent(child.message_content, wide)).toBe('Bの固定値');
  fixture.raw.exec("UPDATE common_vars SET type='image' WHERE id='var-a'");
  await expect(validateQueuedHqDefinitionReferences(fixture.db, child.id, 'b', child.message_content)).rejects.toMatchObject({ failures: [{ reason: 'definition_unavailable' }] });
  fixture.raw.exec("UPDATE common_vars SET type='text' WHERE id='var-a'; UPDATE common_vars SET status='stopped' WHERE id='var-b'");
  const current = fixture.raw.prepare('SELECT * FROM broadcasts WHERE id=?').get(child.id) as typeof child;
  await expect(prepareBroadcastCommonVarSnapshot(fixture.db, current, current.message_content)).rejects.toMatchObject({ failures: [{ reason: 'missing' }] });
  expect(fixture.raw.prepare('SELECT status,common_var_snapshot,stopped_at FROM broadcasts WHERE id=?').get(child.id)).toEqual({ status: 'scheduled', common_var_snapshot: current.common_var_snapshot, stopped_at: expect.any(String) });
  expect(fixture.raw.prepare('SELECT var_key,reason FROM common_var_resolution_failures WHERE source_id=?').all(child.id)).toEqual([{ var_key: 'target_word', reason: 'missing' }]);
});

it('固定の証拠が無い版ずれは、値の文脈があっても許可しない', async () => {
  fixture.raw.exec("UPDATE common_vars SET version=2 WHERE id='var-a'");
  await expect(recipientBroadcastContext(fixture.db, { friendId: 'friend-a', accountId: 'a', displayName: '見本' }, input.messageContent, { vars: { source_word: '見本' } })).rejects.toMatchObject({ failures: [{ reason: 'definition_unavailable' }] });
});

it('元の共通値に含まれる札を再解釈せず、描画済みの解決検査も通る', () => {
  const parts = renderMessageParts([{ id: 'one', messageType: 'text', messageContent: input.messageContent }], { vars: { source_word: 'Aの固定値 {{name}}' } });
  expect(parts[0].messageContent).toBe('Aの固定値 {{name}}');
  expect(() => assertMessagePartsResolved(parts)).not.toThrow();
});

it('差し込み準備失敗だけを再送可にし、送達済み・不明・外部送信履歴を除く', async () => {
  const run = await prepareHqBroadcast(fixture.db, tenant, 'owner', { ...input, accountIds: ['a'] });
  const result = await dispatchHqBroadcast(fixture.db, run, 'owner', 1);
  const id = result.targets[0].broadcastId!;
  fixture.raw.prepare("UPDATE broadcasts SET status='sent' WHERE id=?").run(id);
  const states = [['friend-a', 'failed', null], ['inflight', 'failed', 'now'], ['sent', 'sent', 'now'], ['unknown', 'unknown', 'now'], ['logged', 'failed', null]];
  for (const [friend, state, at] of states) {
    if (friend !== 'friend-a') fixture.raw.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES(?,?,'a')").run(friend, `user-${friend}`);
    fixture.raw.prepare("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,state,error_code,dispatched_at) VALUES(?,?,?,'recipient_interpolation_unresolved',?)").run(id, friend, state, at);
  }
  fixture.raw.prepare("INSERT INTO messages_log(id,friend_id,direction,message_type,content,broadcast_id,line_account_id) VALUES('sent-log','logged','outgoing','text','送達済み',?,'a')").run(id);
  const current = await getHqBroadcastRun(fixture.db, tenant, run.id);
  expect((await readHqBroadcastResult(fixture.db, current)).targets[0].retryableCount).toBe(1);
  expect((await previewHqRetry(fixture.db, current, 'a')).count).toBe(1);
  expect(classifyHqFailure('failed', 'recipient_interpolation_unresolved', 1)).toMatchObject({ retryable: true, code: 'interpolation_missing' });
  expect(classifyHqFailure('unknown', 'recipient_interpolation_unresolved', 1)).toMatchObject({ retryable: false });
});

it('本人なしでも共通参照を解決し、情報欄は理由付きで拒否する', async () => {
  await expect(expandSendCommonVars(fixture.db, input.messageContent, { kind: 'automation', id: 'automation' }, { lineAccountId: 'a' })).resolves.toBe('Aの固定値 {{name}}');
  await expect(expandSendCommonVars(fixture.db, '{{field_ref:missing:1:key}}', { kind: 'automation', id: 'automation' }, { lineAccountId: 'a' })).rejects.toMatchObject({ failures: [{ token: 'field_ref:missing:1:key', reason: 'identity_required' }] });
});

it('送信するURLに定義参照を置いた文面は保存しない', async () => {
  const content = JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'button', action: { type: 'uri', label: '開く', uri: `https://example.test/${input.messageContent}` } }] } });
  await expect(prepareHqBroadcast(fixture.db, tenant, 'owner', { ...input, messageType: 'flex', messageContent: content })).rejects.toMatchObject({ status: 400 });
  expect(fixture.raw.prepare('SELECT COUNT(*) AS n FROM hq_broadcast_runs').get()).toEqual({ n: 0 });
});

it('ひな形の所属検査は期待した拒否を返し、想定外の例外にしない', async () => {
  const definition = { schemaVersion: 1, settings: { name: '案内', keyword: '案内', matchType: 'exact', responseType: 'text', responseContent: input.messageContent }, interpolationMappings: [{ ...mapping, sourceAccountId: 'foreign' }] };
  await expect(canonicalDefinition(fixture.db, 'auto_reply', definition, { tenantId: tenant, actorId: 'owner', role: 'owner', readOnly: false, accountScoped: false })).rejects.toMatchObject({ name: 'Error', status: 422, code: 'REFERENCE_UNAVAILABLE' });
});

it('開始済みの固定版を保ったまま、共通情報更新後も未送信分を再送準備する', async () => {
  const run = await prepareHqBroadcast(fixture.db, tenant, 'owner', { ...input, accountIds: ['a'], scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
  const result = await dispatchHqBroadcast(fixture.db, run, 'owner', 1);
  const id = result.targets[0].broadcastId!;
  const child = fixture.raw.prepare('SELECT * FROM broadcasts WHERE id=?').get(id) as { id: string; line_account_id: string; message_content: string; common_var_snapshot: string };
  await prepareBroadcastCommonVarSnapshot(fixture.db, child, child.message_content);
  fixture.raw.prepare("UPDATE broadcasts SET status='sent' WHERE id=?").run(id);
  fixture.raw.prepare("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,state,error_code) VALUES(?,'friend-a','failed','recipient_interpolation_unresolved')").run(id);
  fixture.raw.exec("UPDATE common_vars SET value='更新後',version=2 WHERE id='var-a'");
  const before = (fixture.raw.prepare('SELECT common_var_snapshot FROM broadcasts WHERE id=?').get(id) as { common_var_snapshot: string }).common_var_snapshot;
  await retryHqBroadcastTarget(fixture.db, await getHqBroadcastRun(fixture.db, tenant, run.id), 'a', 'owner', 1);
  expect(fixture.raw.prepare('SELECT common_var_snapshot,status FROM broadcasts WHERE id=?').get(id)).toEqual({ common_var_snapshot: before, status: 'sending' });
});

it('送り始め前の定義停止は予約を解除し、下書きと理由を残す', async () => {
  const run = await prepareHqBroadcast(fixture.db, tenant, 'owner', { ...input, accountIds: ['a'], scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
  await dispatchHqBroadcast(fixture.db, run, 'owner', 1);
  fixture.raw.exec("UPDATE common_vars SET status='stopped' WHERE id='var-a'");
  const child = fixture.raw.prepare("SELECT * FROM broadcasts WHERE line_account_id='a'").get() as { id: string; line_account_id: string; message_content: string; common_var_snapshot: string };
  await expect(prepareBroadcastCommonVarSnapshot(fixture.db, child, child.message_content)).rejects.toMatchObject({ failures: [{ reason: 'missing' }] });
  expect(fixture.raw.prepare('SELECT status,common_var_snapshot FROM broadcasts WHERE id=?').get(child.id)).toEqual({ status: 'draft', common_var_snapshot: null });
});

it('部分送信後に停止した定義は固定版と送達台帳を保ち、再送前確認は書き込まない', async () => {
  const run = await prepareHqBroadcast(fixture.db, tenant, 'owner', { ...input, accountIds: ['a'] });
  await dispatchHqBroadcast(fixture.db, run, 'owner', 1);
  let child = fixture.raw.prepare("SELECT * FROM broadcasts WHERE line_account_id='a'").get() as { id: string; line_account_id: string; message_content: string; common_var_snapshot: string; track_links: number };
  await prepareBroadcastCommonVarSnapshot(fixture.db, child, child.message_content);
  fixture.raw.prepare("UPDATE broadcasts SET status='sending' WHERE id=?").run(child.id);
  fixture.raw.prepare("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,state,dispatched_at) VALUES(?,'friend-a','sent','now')").run(child.id);
  fixture.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('remaining','user-remaining','a')");
  fixture.raw.prepare("INSERT INTO broadcast_send_claims(broadcast_id,friend_id,state) VALUES(?,'remaining','claimed')").run(child.id);
  fixture.raw.exec("UPDATE common_vars SET status='stopped' WHERE id='var-a'");
  child = fixture.raw.prepare('SELECT * FROM broadcasts WHERE id=?').get(child.id) as typeof child;
  const changes = fixture.raw.prepare('SELECT total_changes() AS n').get();
  const checked = await preflightHqBroadcast(fixture.db, run, false, undefined, { accountId: 'a', broadcast: { ...child, message_type: 'text' } });
  expect(checked[0].blockedReasons.length).toBeGreaterThan(0);
  expect(fixture.raw.prepare('SELECT total_changes() AS n').get()).toEqual(changes);
  await expect(prepareBroadcastCommonVarSnapshot(fixture.db, child, child.message_content)).rejects.toBeDefined();
  expect(fixture.raw.prepare('SELECT status,common_var_snapshot,stopped_at FROM broadcasts WHERE id=?').get(child.id)).toEqual({ status: 'sending', common_var_snapshot: child.common_var_snapshot, stopped_at: expect.any(String) });
  expect(fixture.raw.prepare('SELECT friend_id,state FROM broadcast_send_claims WHERE broadcast_id=? ORDER BY friend_id').all(child.id)).toEqual([{ friend_id: 'friend-a', state: 'sent' }, { friend_id: 'remaining', state: 'failed' }]);
  fixture.raw.exec("UPDATE common_vars SET status='active',version=2 WHERE id='var-a'");
  await retryHqBroadcastTarget(fixture.db, await getHqBroadcastRun(fixture.db, tenant, run.id), 'a', 'owner', 2);
  expect(fixture.raw.prepare('SELECT common_var_snapshot,stopped_at FROM broadcasts WHERE id=?').get(child.id)).toEqual({ common_var_snapshot: child.common_var_snapshot, stopped_at: null });
});

it('シナリオと自動応答の配布も、店の定義へ変換してから保存する', async () => {
  const source = parseScenarioDefinition({ schemaVersion: 1, scenario: { name: '案内', description: null }, steps: [{ id: 'one', delayMinutes: 0, messageType: 'text', messageContent: input.messageContent }], interpolationMappings: [mapping] });
  const mapped = await mappedScenarioDefinition(fixture.db, 'b', source);
  const snapshot = await scenarioSnapshot(fixture.db, 'b');
  const plan = planScenario('b', mapped, snapshot, [{ sourceId: 'scenario', itemKind: 'scenario', mode: 'create' }]);
  await fixture.db.batch(plan.statements.map(statement => fixture.db.prepare(statement.sql).bind(...statement.bindings)));
  expect(fixture.raw.prepare('SELECT message_content FROM scenario_steps').all()).toEqual([{ message_content: '{{var_ref:var-b:1:target_word}}' }]);
  const reply = await parseDeliveryDefinition(fixture.db, 'auto_reply', { schemaVersion: 1, settings: { name: '案内', keyword: '案内', matchType: 'exact', responseType: 'text', responseContent: input.messageContent }, interpolationMappings: [mapping] });
  expect(await validateDeliveryReferences(fixture.db, 'b', 'auto_reply', reply)).toMatchObject({ responseContent: '{{var_ref:var-b:1:target_word}}' });
});

it('送らない管理用の題名は差し込みとして評価しない', async () => {
  const run = await prepareHqBroadcast(fixture.db, tenant, 'owner', { ...input, title: '{{field_ref:unknown:1:key}}' });
  expect((await preflightHqBroadcast(fixture.db, run)).every(row => row.blockedReasons.length === 0)).toBe(true);
});
