import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { it, expect } from 'vitest';
import { asD1 } from './d1-test-helper.js';
import { updateTagDefinition } from '../src/tag-definitions.js';

it.each([false,true])('rejects the losing update and rolls back its receipt and actions (actions=%s)', async (actions) => {
  const raw = new Database(':memory:');
  raw.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));
  raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c','A','','');
    INSERT INTO tags(id,line_account_id,name,version) VALUES('t','a','original',1);`);
  const base = asD1(raw);
  const db = {...base, batch: async (statements: D1PreparedStatement[]) => {
    // Another writer wins after our read, immediately before our atomic batch.
    raw.prepare("UPDATE tags SET name='winner', version=2 WHERE id='t'").run();
    return base.batch(statements);
  }} as D1Database;
  await expect(updateTagDefinition(db,{tagId:'t',lineAccountId:'a',expectedVersion:1,name:'loser',
    ...(actions ? {actions:[{id:'x',type:'add_tag',params:{tagId:'t'}}]} : {})}, {idempotencyKey:'loser-request'}))
    .rejects.toMatchObject({code:'version_conflict'});
  expect(raw.prepare("SELECT name,version FROM tags WHERE id='t'").get()).toEqual({name:'winner',version:2});
  expect(raw.prepare('SELECT count(*) AS n FROM tag_update_requests').get()).toEqual({n:0});
  expect(raw.prepare('SELECT count(*) AS n FROM common_actions').get()).toEqual({n:0});
  raw.close();
});

it('only replays a receipt committed by a winning writer using the same key', async () => {
  const raw = new Database(':memory:');
  raw.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));
  raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c','A','','');
    INSERT INTO tags(id,line_account_id,name,version) VALUES('t','a','original',1);`);
  const base = asD1(raw);
  const input = {tagId:'t',lineAccountId:'a',expectedVersion:1,name:'winner'};
  const options = {idempotencyKey:'same-request'};
  const db = {...base, batch: async (statements: D1PreparedStatement[]) => {
    await updateTagDefinition(base,input,options);
    return base.batch(statements);
  }} as D1Database;
  const result = await updateTagDefinition(db,input,options);
  expect(result.replayed).toBe(true);
  expect(result.detail.tag.name).toBe('winner');
  expect(raw.prepare('SELECT count(*) AS n FROM tag_update_requests').get()).toEqual({n:1});
  raw.close();
});

it('reports a linked action draft race as conflict without committing a receipt', async () => {
  const raw=new Database(':memory:');
  raw.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));
  raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c','A','','');
    INSERT INTO tags(id,line_account_id,name,version) VALUES('t','a','original',1);`);
  const base=asD1(raw);
  const created=await updateTagDefinition(base,{tagId:'t',lineAccountId:'a',expectedVersion:1,actions:[{id:'x',type:'add_tag',params:{tagId:'t'}}]});
  const automation=created.detail.automation!;
  raw.prepare("INSERT INTO common_action_versions(id,common_action_id,version_number,status,action_config) VALUES('other',?,2,'draft','[]')").run(automation.id);
  const db={...base,batch:async(statements:D1PreparedStatement[])=>{
    raw.prepare("UPDATE common_actions SET current_draft_version_id='other' WHERE id=?").run(automation.id);
    return base.batch(statements);
  }} as D1Database;
  await expect(updateTagDefinition(db,{tagId:'t',lineAccountId:'a',expectedVersion:2,
    automationId:automation.id,automationDraftVersion:automation.draftVersion!.id,actions:[]},{idempotencyKey:'draft-race'}))
    .rejects.toMatchObject({code:'automation_conflict'});
  expect(raw.prepare('SELECT count(*) AS n FROM tag_update_requests').get()).toEqual({n:0});
  raw.close();
});

it('reports concurrent deletion as conflict and does not create a receipt', async () => {
  const raw=new Database(':memory:');
  raw.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));
  raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c','A','','');
    INSERT INTO tags(id,line_account_id,name,version) VALUES('t','a','original',1);`);
  const base=asD1(raw);
  const db={...base,batch:async(statements:D1PreparedStatement[])=>{
    raw.exec("DELETE FROM tags WHERE id='t'");return base.batch(statements);
  }} as D1Database;
  await expect(updateTagDefinition(db,{tagId:'t',lineAccountId:'a',expectedVersion:1,name:'new'},{idempotencyKey:'deleted'}))
    .rejects.toMatchObject({code:'version_conflict'});
  expect(raw.prepare('SELECT count(*) AS n FROM tag_update_requests').get()).toEqual({n:0});
  raw.close();
});
