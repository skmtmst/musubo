import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asD1 } from './d1-test-helper.js';
import { upsertFriend } from '../src/friends/index.js';
import { encodeScopedFriendLineUserId } from '../src/friend-account-identity.js';
import { ensureWorkflowStep } from '../src/workflow-steps.js';

const root = new URL('../', import.meta.url);
const migration = '787_workflow_customer_redaction.sql';
const patch = readFileSync(new URL(`migrations/${migration}`, root), 'utf8');
const columnEnd = patch.indexOf(';') + 1;
const columnPatch = patch.slice(0, columnEnd);
const redactionPatch = patch.slice(columnEnd);
const baselines = new Map<string, Buffer>();
let raw: Database.Database, db: D1Database;

async function replay(exclude787: boolean) {
  const memory = new Database(':memory:');
  try {
    memory.exec(readFileSync(new URL('schema.sql', root), 'utf8'));
    const files = readdirSync(new URL('migrations/', root)).filter(file => file.endsWith('.sql'))
      .sort((a, b) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b));
    let statements = 0;
    for (const file of files) {
      if (file === migration) {
        if (exclude787) {
          // 826のトリガーと831の表再構築に必要な列だけを用意する。
          // 787の索引・送信防止トリガーは全migrationの後で適用する。
          expect((memory.pragma('table_info(workflow_steps)') as { name: string }[]).some(c => c.name === 'customer_redaction_requested_at')).toBe(false);
          memory.exec(columnPatch);
          continue;
        }
        // 空DBから番号順で進み、797の列がない段階でも787の実トリガーを動かす。
        baselines.set('before797', memory.serialize());
        memory.exec(patch);
        continue;
      }
      for (const statement of readFileSync(new URL(`migrations/${file}`, root), 'utf8')
        .split(/;\s*(?:\r?\n|$)/).map(sql => sql.trim()).filter(Boolean)) {
        try { memory.exec(statement); }
        catch (error) { if (!/duplicate column name|already exists/i.test(String(error))) throw new Error(`${file}: ${String(error)}`); }
        if (++statements % 50 === 0) await new Promise<void>(resolve => setImmediate(resolve));
      }
    }
    if (exclude787) {
      // 列以外の787を遅れて適用し、削除受付後の送信防止を全状態で検証する。
      expect((memory.pragma('table_xinfo(friends)') as { name: string }[]).some(c => c.name === 'line_platform_user_id')).toBe(true);
      expect((memory.pragma('table_info(workflow_steps)') as { name: string }[]).some(c => c.name === 'customer_redaction_requested_at')).toBe(true);
      expect(memory.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='workflow_steps_no_deleted_customer_insert'").all()).toEqual([]);
      memory.exec(redactionPatch);
    }
    return memory.serialize();
  } finally { memory.close(); }
}

beforeAll(async () => {
  baselines.set('emptyReplay', await replay(false));
  baselines.set('mainReplayThen787', await replay(true));
}, 120_000);
afterEach(() => raw?.close());

describe.each(['before797', 'emptyReplay', 'mainReplayThen787'])('787の本人・店舗照合：%s', mode => {
  beforeEach(() => {
    raw = new Database(baselines.get(mode)!);
    if (mode === 'before797') raw.exec(patch);
    raw.pragma('foreign_keys = ON');
    db = asD1(raw);
    for (const id of ['a', 'b']) raw.prepare(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret)
      VALUES (?,?,?,'fake','fake')`).run(id, id, id);
  });
  const friend = (account = 'a', uid = 'U_synthetic') => upsertFriend(db, { lineAccountId: account, lineUserId: uid });
  const journal = (id: string, action = 'deleting') => raw.prepare(`INSERT INTO operation_audit(id,target_kind,target_id,action,actor_id,friend_id,detail_json)
    VALUES (?,'customer_deletion',?,?,'owner',?,?)`).run(`customer-delete:friend_data:${id}`, id, action, id, JSON.stringify({ accountId: 'a' }));
  const insert = (subject: string, input: unknown, account = 'a') => ensureWorkflowStep(db,
    { scopeId: `line:${account}`, processKind: 'line_event', subjectId: subject, stepKey: 'send' }, { input });

  it('実トリガーの宛先照合はfriendsの主キーを引き、全件走査しない', async () => {
    const owner = await friend();
    journal(owner.id);
    const trigger = raw.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='workflow_steps_no_deleted_customer_insert'")
      .get() as { sql: string };
    const condition = trigger.sql.match(/\bWHEN\s+([\s\S]+)\s+BEGIN SELECT RAISE/)![1]
      .replace(/\bNEW\.scope_id/g, '@scope').replace(/\bNEW\.input_json/g, '@input');
    const plan = raw.prepare(`EXPLAIN QUERY PLAN SELECT 1 WHERE ${condition}`)
      .all({ scope: 'line:a', input: JSON.stringify({ to: owner.line_user_id }) }) as { detail: string }[];
    expect(plan.filter(row => /\bSCAN f\b/.test(row.detail))).toEqual([]);
    expect(plan.some(row => /SEARCH f USING INDEX .*\(id=\?\)/.test(row.detail))).toBe(true);
  });
  it.each(['to', 'snapshot.to', 'toLineUserId'])('実作成した新旧の友だちの公開UIDを%sで指定しても削除受付中は挿入を拒む', async path => {
    const owner = await friend();
    expect(owner.line_user_id).toBe('U_synthetic');
    const storage = raw.prepare('SELECT line_user_id FROM friends WHERE id=?').get(owner.id) as { line_user_id: string };
    expect(storage.line_user_id).toBe(mode === 'before797' ? 'U_synthetic' : encodeScopedFriendLineUserId(owner.id, owner.line_user_id, 'a'));
    journal(owner.id);
    const input = path === 'snapshot.to' ? { snapshot: { to: owner.line_user_id } } : { [path]: owner.line_user_id };
    await expect(insert(path, input)).rejects.toThrow('workflow_customer_redaction_pending');
    expect(raw.prepare('SELECT count(*) n FROM workflow_steps').get()).toEqual({ n: 0 });
  });
  it('列のない旧DBにscope保存値があっても同じ公開UID規則で照合する', async () => {
    const owner = await friend();
    raw.prepare('UPDATE friends SET line_user_id=? WHERE id=?').run(encodeScopedFriendLineUserId(owner.id, owner.line_user_id, 'a'), owner.id);
    journal(owner.id);
    await expect(insert('scoped', { to: owner.line_user_id })).rejects.toThrow('workflow_customer_redaction_pending');
  });
  it('同じ公開UIDの別店舗と別の友だちは止めない', async () => {
    const owner = await friend();
    const other = await friend('b', mode === 'before797' ? 'U_other_store' : owner.line_user_id);
    const localOther = await friend('a', 'U_other');
    journal(owner.id);
    await expect(insert('other-store', { to: other.line_user_id }, 'b')).resolves.toBeTruthy();
    await expect(insert('other-person', { to: localOther.line_user_id })).resolves.toBeTruthy();
    await expect(insert('wrong-store-id', { friendId: owner.id }, 'b')).resolves.toBeTruthy();
  });
  it.each(['deleting', 'retryable', 'deleted'])('削除記録が%sの古いfriend指定を止め、再登録した新friendは許す', async action => {
    const owner = await friend();
    journal(owner.id, action);
    if (action !== 'deleted') {
      await expect(insert('before', { to: owner.line_user_id })).rejects.toThrow('workflow_customer_redaction_pending');
      return;
    }
    raw.prepare('DELETE FROM friends WHERE id=?').run(owner.id);
    const registered = await friend();
    expect(registered.id).not.toBe(owner.id);
    await expect(insert('old-explicit', { friendId: owner.id })).rejects.toThrow('workflow_customer_redaction_pending');
    await expect(insert('new-to', { to: registered.line_user_id })).resolves.toBeTruthy();
    await expect(insert('new-id', { friendId: registered.id, to: registered.line_user_id })).resolves.toBeTruthy();
  });
  it('別のfriendのprefixを勝手に取り除かず、生のUIDとして扱う', async () => {
    const uid = 'musubo-scope:someone-else:U_synthetic';
    const owner = await friend('a', uid);
    journal(owner.id);
    await expect(insert('full', { to: uid })).rejects.toThrow('workflow_customer_redaction_pending');
    await expect(insert('suffix', { to: 'U_synthetic' })).resolves.toBeTruthy();
  });
});
