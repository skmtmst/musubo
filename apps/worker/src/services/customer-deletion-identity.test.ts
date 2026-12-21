import { afterEach, describe, expect, it, vi } from 'vitest';
import { upsertFriend, finishWorkflowStep } from '@line-crm/db';
import type { LineClient } from '@line-crm/line-sdk';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { deleteCustomerData } from './customer-data-deletion.js';
import { customerDestinationBlocked, customerDestinationDigest } from './customer-deletion-destination.js';
import { CUSTOMER_WORKFLOW_WAIT_MS, redactCustomerWorkflows } from './customer-workflow-redaction.js';
import { acquireWorkflow } from './workflow-execution.js';
import { workflowLineClient } from './workflow-line-client.js';

let sql: SqliteD1;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); sql?.raw.close(); });
function setup(legacy = false) {
  sql = createTestD1({ foreignKeys: true });
  if (legacy) {
    // 797追加前の列構成。生成列に依存する797の索引・トリガーもfixture内だけ外す。
    const objects = sql.raw.prepare("SELECT type,name FROM sqlite_master WHERE type IN ('index','trigger') AND sql LIKE '%line_platform_user_id%'").all() as { type: string; name: string }[];
    for (const object of objects) sql.raw.exec(`DROP ${object.type} "${object.name}"`);
    sql.raw.exec('ALTER TABLE friends DROP COLUMN line_platform_user_id');
  }
  for (const id of ['a', 'b']) sql.raw.prepare(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret)
    VALUES (?,?,?,'token','secret')`).run(id, id, id);
}
const makeFriend = (account = 'a', uid = 'U_synthetic') => upsertFriend(sql.db, { lineAccountId: account, lineUserId: uid, displayName: 'Synthetic' });
const deletion = (id: string, accountId = 'a', lineUserId = 'U_synthetic') => ({ kind: 'friend_data' as const, id, friendId: id, accountId, lineUserId });
const root = (subjectId: string, account = 'a') => ({ scopeId: `line:${account}`, processKind: 'line_event', subjectId });
const client = (execution: NonNullable<Awaited<ReturnType<typeof acquireWorkflow>>>, send: ReturnType<typeof vi.fn>) =>
  workflowLineClient({ pushMessage: send } as unknown as LineClient, execution);

// 実際の作成関数により保存形式とAPI公開形式の差も検証する。
describe.each([false, true])('本人照合・旧DB=%s', legacy => {
  it('削除・匿名化・別店の保存・停止・実再登録後の新規送信を通す', async () => {
    setup(legacy);
    const friend = await makeFriend();
    const other = await makeFriend('b', legacy ? 'U_other' : 'U_synthetic');
    expect(friend.line_user_id).toBe('U_synthetic');
    const stored = sql.raw.prepare('SELECT line_user_id FROM friends WHERE id=?').get(friend.id) as { line_user_id: string };
    expect(stored.line_user_id).toBe(legacy ? 'U_synthetic' : `musubo-scope:${friend.id}:U_synthetic`);
    const execution = (await acquireWorkflow(sql.db, root('deleted-event')))!;
    const otherExecution = (await acquireWorkflow(sql.db, root('other-event', 'b')))!;
    const send = vi.fn().mockRejectedValue(new Error('lost response'));
    await expect(client(execution, send).pushMessage('U_synthetic', [{ type: 'text', text: 'private-body' }])).rejects.toThrow();
    await expect(client(otherExecution, send).pushMessage(other.line_user_id, [{ type: 'text', text: 'other-body' }])).rejects.toThrow();
    await deleteCustomerData({ DB: sql.db }, deletion(friend.id), 'owner');
    expect(sql.raw.prepare('SELECT id FROM friends WHERE id=?').get(friend.id)).toBeUndefined();
    expect(sql.raw.prepare('SELECT id FROM friends WHERE id=?').get(other.id)).toBeTruthy();
    const step = sql.raw.prepare("SELECT * FROM workflow_steps WHERE subject_id='deleted-event' AND step_key LIKE 'line:%'").get() as { customer_redaction_requested_at: number };
    expect(step.customer_redaction_requested_at).toBeTypeOf('number');
    const digest = await customerDestinationDigest('a', 'U_synthetic');
    expect(await customerDestinationBlocked(sql.db, digest, 'a', 'U_synthetic')).toBe(true);
    expect(await customerDestinationBlocked(sql.db, await customerDestinationDigest('b', other.line_user_id), 'b', other.line_user_id)).toBe(false);
    await redactCustomerWorkflows(sql.db, step.customer_redaction_requested_at + CUSTOMER_WORKFLOW_WAIT_MS);
    const redacted = sql.raw.prepare("SELECT status,input_json,result_json FROM workflow_steps WHERE subject_id='deleted-event' AND step_key LIKE 'line:%'").get();
    expect(redacted).toMatchObject({ status: 'canceled', input_json: '{"redacted":true}' });
    expect(JSON.stringify(redacted)).not.toMatch(/U_synthetic|private-body/);
    expect(sql.raw.prepare("SELECT input_json FROM workflow_steps WHERE subject_id='other-event' AND step_key LIKE 'line:%'").get()).toMatchObject({ input_json: expect.stringContaining('other-body') });
    expect(await customerDestinationBlocked(sql.db, digest, 'a', 'U_synthetic')).toBe(false);
    const registered = await makeFriend();
    expect(registered.id).not.toBe(friend.id);
    expect(await customerDestinationBlocked(sql.db, digest, 'a', 'U_synthetic')).toBe(false);
    // 再登録しても結果不明だった古い送信は復活させない。
    await expect(client(execution, send).pushMessage('U_synthetic', [{ type: 'text', text: 'changed' }])).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
    send.mockResolvedValue({ requestId: 'new-request' });
    const newExecution = (await acquireWorkflow(sql.db, root('new-after-registration')))!;
    await client(newExecution, send).pushMessage('U_synthetic', [{ type: 'text', text: 'new-consent' }]);
    expect(send).toHaveBeenCalledTimes(3);
  });
  it('UID不一致・別店舗指定は削除開始前に止める', async () => {
    setup(legacy);
    const friend = await makeFriend();
    for (const target of [deletion(friend.id, 'b'), deletion(friend.id, 'a', 'U_wrong')]) {
      await expect(deleteCustomerData({ DB: sql.db }, target, 'owner')).rejects.toMatchObject({ status: 409, code: 'deletion_identity_conflict' });
    }
    expect(sql.raw.prepare('SELECT id FROM friends WHERE id=?').get(friend.id)).toBeTruthy();
    expect(sql.raw.prepare("SELECT count(*) n FROM operation_audit WHERE target_kind='customer_deletion'").get()).toEqual({ n: 0 });
  });
  it('R2待機中のUID変更を検出し、別人の行を消さない', async () => {
    setup(legacy);
    const friend = await makeFriend();
    sql.raw.prepare("INSERT INTO forms(id,name,fields) VALUES ('form','Form','[]')").run();
    sql.raw.prepare("INSERT INTO form_submissions(id,form_id,friend_id,data) VALUES ('answer','form',?,'{}')").run(friend.id);
    sql.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('scan','a','form_file','private/key','file.pdf','application/pdf',10,'clean')");
    sql.raw.prepare(`INSERT INTO form_submission_files(id,line_account_id,form_id,block_id,friend_id,submission_id,file_kind,side,r2_key,filename,mime_type,size_bytes,scan_id,created_at)
      VALUES ('file','a','form','block',?,'answer','identity','single','private/key','file.pdf','application/pdf',10,'scan','now')`).run(friend.id);
    await expect(deleteCustomerData({ DB: sql.db, IMAGES: { delete: async () => {
      sql.raw.prepare('UPDATE friends SET line_user_id=? WHERE id=?').run('U_changed', friend.id);
    } } }, deletion(friend.id), 'owner')).rejects.toMatchObject({ status: 503 });
    expect(sql.raw.prepare('SELECT line_user_id FROM friends WHERE id=?').get(friend.id)).toEqual({ line_user_id: 'U_changed' });
    expect(sql.raw.prepare("SELECT id FROM form_submissions WHERE id='answer'").get()).toBeTruthy();
  });
});

it('旧保存形式を新DBで引き継いだ友だちも公開UIDで削除する', async () => {
  setup(true);
  const friend = await makeFriend();
  sql.raw.exec(`ALTER TABLE friends ADD COLUMN line_platform_user_id TEXT GENERATED ALWAYS AS (line_user_id) VIRTUAL`);
  await expect(deleteCustomerData({ DB: sql.db }, deletion(friend.id), 'owner')).resolves.toMatchObject({ deleted: true });
});

it('結果不明は7日後も自動再送せず、削除後は長いleaseでも期限で本文・宛先を消す', async () => {
  setup();
  const friend = await makeFriend();
  const execution = (await acquireWorkflow(sql.db, root('unknown-event')))!;
  const send = vi.fn().mockRejectedValue(new Error('lost response'));
  await expect(client(execution, send).pushMessage('U_synthetic', [{ type: 'text', text: 'private-body' }])).rejects.toThrow();
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + CUSTOMER_WORKFLOW_WAIT_MS + 1);
  await expect(client(execution, send).pushMessage('U_synthetic', [{ type: 'text', text: 'retry' }])).rejects.toThrow('delivery_unknown');
  expect(send).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
  sql.raw.prepare("UPDATE workflow_steps SET status='running',lease_owner='stale',lease_expires_at=? WHERE step_key LIKE 'line:%'").run(now + CUSTOMER_WORKFLOW_WAIT_MS * 2);
  await deleteCustomerData({ DB: sql.db }, deletion(friend.id), 'owner');
  const step = sql.raw.prepare("SELECT customer_redaction_requested_at requested FROM workflow_steps WHERE step_key LIKE 'line:%'").get() as { requested: number };
  // 期限直前なら保持し、7日ちょうどで消す。異常に長いleaseも保存延長の理由にしない。

  expect(await redactCustomerWorkflows(sql.db, step.requested + CUSTOMER_WORKFLOW_WAIT_MS - 1)).toBe(0);
  expect(await redactCustomerWorkflows(sql.db, step.requested + CUSTOMER_WORKFLOW_WAIT_MS)).toBe(2);
  expect(sql.raw.prepare("SELECT status,input_json FROM workflow_steps WHERE step_key LIKE 'line:%'").get()).toEqual({ status: 'canceled', input_json: '{"redacted":true}' });
  const canceled = sql.raw.prepare("SELECT step_key FROM workflow_steps WHERE step_key LIKE 'line:%'").get() as { step_key: string };
  await expect(finishWorkflowStep(sql.db, { ...root('unknown-event'), stepKey: canceled.step_key }, 'stale',
    { result: { to: 'U_synthetic', body: 'late-private-result' }, now: step.requested + CUSTOMER_WORKFLOW_WAIT_MS })).rejects.toThrow();
  expect(JSON.stringify(sql.raw.prepare("SELECT input_json,result_json FROM workflow_steps WHERE step_key LIKE 'line:%'").get()))
    .not.toMatch(/U_synthetic|private-body|late-private-result/);
});
