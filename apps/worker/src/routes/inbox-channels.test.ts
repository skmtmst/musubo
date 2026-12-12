import { authMiddleware } from '../middleware/auth.js';
import { Hono } from 'hono';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { chats } from './chats.js';
import { supportInbox } from './support-inbox.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
let db: SqliteD1;
const staff: AuthenticatedStaff = {id:'hq',name:'見本 管理者',role:'admin',readOnly:false,permissionKeys:[]};
function app(actor=staff) {
  const app = new Hono<Env>();
  app.use('*',async(c,next)=>{ c.set('staff',actor); c.env={DB:db.db} as Env['Bindings']; await next(); });
  app.route('/',chats); app.route('/',supportInbox);
  return app;
}
function line(id:string, at:string, account='a') {
  db.raw.prepare("INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES(?,?,?,?)").run(id,id,`見本 ${id}`,account);
  db.raw.prepare("INSERT INTO chats(id,friend_id,status,last_message_at,created_at,updated_at) VALUES(?,?,'unread',?,?,?)").run(id,id,at,at,at);
  db.raw.prepare("INSERT INTO messages_log(id,friend_id,direction,message_type,content,created_at) VALUES(?,?,'incoming','text',?,?)").run(id,id,`問い合わせ ${id}`,at);
}
function ig(id:string, at:string, account='a') {
  db.raw.prepare("INSERT INTO instagram_messages(id,line_account_id,instagram_id,sender_id,recipient_id,content,received_at,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(id,account,`business-${account}`,id,`business-${account}`,`問い合わせ ${id}`,at,at);
}
function email(id:string,at:string,account='a') {
  db.raw.prepare("INSERT OR IGNORE INTO account_email_connections(id,account_id,address,mailbox,status,created_at) VALUES(?,?,?,?,'connected',?)").run(`conn-${account}`,account,`${account}@example.test`,`${account}@example.test`,at);
  db.raw.prepare("INSERT INTO account_email_threads(id,connection_id,customer_email,subject,last_message_at) VALUES(?,?,?,?,?)").run(id,`conn-${account}`,`${id}@example.test`,`見本 ${id}`,at);
  db.raw.prepare("INSERT INTO account_email_messages(id,thread_id,dedup_key,subject,body_text,created_at) VALUES(?,?,?,?,?,?)").run(id,id,id,`見本 ${id}`,`問い合わせ ${id}`,at);
}
beforeEach(()=>{
  db=createTestD1();
  db.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES
    ('a','ca','見本A','',''),('b','cb','見本B','','');
    INSERT INTO staff_members(id,name,role,api_key,account_scope) VALUES('hq','見本 管理者','admin','unused','all'),('store','見本 店担当','staff','unused-store','accounts');
    INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('store','a','2026-12-12');
    INSERT INTO support_email_threads(id,customer_email,subject,normalized_subject,status,last_message_at,last_incoming_at,created_at,updated_at)
      VALUES('shared','shared@example.test','共有','共有','unread','2026-12-12T06:00:00Z','2026-12-12T06:00:00Z','2026-12-12T06:00:00Z','2026-12-12T06:00:00Z');`);
});
afterEach(()=>db.raw.close());
type Row={id:string;channel:string;lineAccountId:string;instagramId?:string;emailSource?:string;threadId?:string;connectionId?:string};
type Page={data:Row[];nextCursor:Record<string,string>|null};
async function list(query:Record<string,string>={},actor=staff):Promise<Page> {
  const res=await app(actor).request('/api/chats?'+new URLSearchParams({lineAccountId:'a',channel:'all',sort:'latest',...query}));
  expect(res.status).toBe(200);
  return res.json();
}
it('3経路を実時刻の最新順で返し、共有メールと別店は混ぜない',async()=>{
  line('line','2026-12-12T12:00:00+09:00'); ig('ig','2026-12-12T03:01:00Z'); email('mail','2026-12-12T12:02:00+09:00');
  email('other-mail','2026-12-12T14:00:00+09:00','b'); ig('other-ig','2026-12-12T05:00:00Z','b');
  const page=await list();
  expect(page.data.map(row=>row.channel)).toEqual(['email','instagram','line']);
  expect(page.data.every(row=>row.lineAccountId==='a')).toBe(true);
  expect(page.data[0]).toMatchObject({emailSource:'account',threadId:'mail',connectionId:'conn-a'});
  expect(page.data[1]).toMatchObject({instagramId:'business-a'});
});
it.each(['latest','unread_first'])('%sの同時刻の3経路は追加ページで欠落・重複しない',async sort=>{
  line('zz-line','2026-12-12T12:00:00+09:00'); ig('ig','2026-12-12T03:00:00Z'); email('mail','2026-12-12T12:00:00+09:00');
  let query:Record<string,string>={sort,limit:'1'};
  const rows:Row[]=[];
  for(let page=0;page<4;page++) {
    const body=await list(query); rows.push(...body.data);
    if(!body.nextCursor) break;
    query={sort,limit:'1',...body.nextCursor};
  }
  expect(rows).toHaveLength(3);
  expect(new Set(rows.map(row=>row.id)).size).toBe(3);
});
it('経路・検索・未読の一覧と件数が同じ条件になる',async()=>{
  line('line','2026-12-12T03:00:00Z'); ig('ig','2026-12-12T03:01:00Z'); email('mail','2026-12-12T03:02:00Z');
  for(const channel of ['all','line','instagram','email']) {
    for(const q of ['', '問い合わせ', '見つからない']) {
      const query={channel,q,unreadOnly:'1'};
      const body=await list(query);
      const counts=await app().request('/api/chats/quick-counts?'+new URLSearchParams({lineAccountId:'a',...query}));
      expect(counts.status).toBe(200);
      expect((await counts.json() as {data:{all:number}}).data.all).toBe(body.data.length);
    }
  }
});
it('別店・別統括と曖昧な店指定を拒否する',async()=>{
  email('mail','2026-12-12T03:02:00Z');
  const store={...staff,id:'store',role:'staff' as const,permissionKeys:['/chats']};
  for(const path of ['/api/chats?channel=all&lineAccountId=b','/api/chats/quick-counts?channel=all&lineAccountId=b']) {
    expect((await app(store).request(path)).status).toBe(404);
  }
  expect((await app({...staff,tenantId:'other'}).request('/api/chats?channel=all&lineAccountId=a')).status).toBe(404);
  expect((await app().request('/api/chats?channel=all&lineAccountId=a&accountId=b')).status).toBe(400);
  expect((await app().request('/api/chats?channel=all&lineAccountId=a&beforeAt=invalid&beforeId=id')).status).toBe(400);
});
it('共有メールは統括の専用口だけで読み、店担当は直接IDを指定しても読めない',async()=>{
  const store={...staff,id:'store',role:'staff' as const,permissionKeys:['/chats']};
  expect((await app().request('/api/support/inbox?channel=email')).status).toBe(200);
  const selected=await app().request('/api/support/inbox?channel=email&lineAccountId=a');
  expect((await selected.json() as {data:{items:unknown[]}}).data.items).toEqual([]);
  for(const path of ['/api/support/inbox?channel=email','/api/support/email/threads/shared']) {
    expect((await app(store).request(path)).status).toBe(403);
  }
});

it.each(['latest','unread_first'])('%s: ID順が経路をまたぐ5件をlimit=1/2で取り切り、末尾にカーソルを返さない',async sort=>{
  for(const id of ['a-line','g-line','zz-line']) line(id,'2026-12-12T12:00:00+09:00');
  ig('ig','2026-12-12T03:00:00Z'); email('mail','2026-12-12T03:00:00Z');
  for(const limit of ['1','2']) {
    let cursor:Record<string,string>={}; const ids:string[]=[];
    for(let i=0;i<6;i++) {
      const body=await list({sort,limit,...cursor}); ids.push(...body.data.map(row=>row.id));
      if(!body.nextCursor) { expect(ids).toHaveLength(5); break; }
      expect(ids.length).toBeLessThan(5); cursor=body.nextCursor;
    }
    expect(new Set(ids).size).toBe(5);
  }
});
it('日付だけ・JST・UTC・時刻なしを実時刻順で全件ページングする',async()=>{
  line('date','2026-12-12'); line('space','2026-12-12 12:00:00'); line('mixed','2026-12-12T12:00:00+09:00');
  db.raw.prepare("UPDATE messages_log SET line_event_at='2026-12-12T04:00:00Z' WHERE id='mixed'").run();
  for(const id of ['empty1','empty2']) {
    line(id,'2026-12-11'); db.raw.prepare('DELETE FROM messages_log WHERE friend_id=?').run(id);
    db.raw.prepare('UPDATE chats SET last_message_at=NULL WHERE friend_id=?').run(id);
  }
  let cursor:Record<string,string>={}; const ids:string[]=[];
  for(let i=0;i<6;i++) { const body=await list({limit:'1',...cursor}); ids.push(...body.data.map(row=>row.id)); if(!body.nextCursor) break; cursor=body.nextCursor; }
  expect(ids).toEqual(['mixed','space','date','empty2','empty1']);
});
it('status=all・担当・未読・要返信・期限超過の一覧と件数が一致する',async()=>{
  line('line','2026-12-12T03:00:00Z'); ig('ig','2026-12-12T03:01:00Z'); email('mail','2026-12-12T03:02:00Z');
  db.raw.prepare("UPDATE chats SET assignee_staff_id='hq'").run();
  for(const channel of ['all','line','instagram','email']) for(const assignee of ['', 'staff:hq','unassigned']) for(const quickFilter of ['', 'reply','overdue']) {
    const query={channel,status:'all',assignee,quickFilter}; const body=await list(query);
    const res=await app().request('/api/chats/quick-counts?'+new URLSearchParams({lineAccountId:'a',...query}));
    expect(res.status).toBe(200); const counts=(await res.json() as {data:Record<string,number>}).data;
    expect(counts[quickFilter || 'all']).toBe(body.data.length);
  }
});
it('適用できないSLA条件と不正・不足の未読カーソルを拒否する',async()=>{
  for(const query of ['slaState=overdue','beforeUnread=x','sort=unread_first&beforeAt=2026-12-12&beforeId=id'])
    expect((await app().request('/api/chats?channel=all&'+query)).status).toBe(400);
});
it.each(['is_active=0',"assigned_line_account_id='a'","account_scope='accounts'","role='staff'"])
  ('認証文脈が古くてもDBの統括権限変更を共有メールの全入口へ反映する: %s',async update=>{
    db.raw.exec('UPDATE staff_members SET '+update+" WHERE id='hq'");
    for(const path of ['/api/support/summary','/api/support/inbox?channel=all']) {
      const res=await app().request(path); expect(res.status).toBe(200);
      const body=await res.json() as {data:{email?:number;summary?:{email:number};items?:{channel:string}[]}};
      expect(body.data.summary?.email ?? body.data.email).toBe(0);
      expect(body.data.items?.some(row=>row.channel==='email') ?? false).toBe(false);
    }
    for(const path of ['/api/support/inbox?channel=email','/api/support/email/threads/shared','/api/operators?channel=email'])
      expect((await app().request(path)).status).toBe(403);
});
it('Instagramを含む保存検索を保存・取得し、店メールと時刻境界で集計する',async()=>{
  line('line','2026-12-12T03:00:00Z'); ig('ig','2026-12-12T03:01:00Z'); email('mail','2026-12-12T03:02:00Z');
  ig('other','2026-12-12T03:01:00Z','b'); email('other','2026-12-12T03:02:00Z','b');
  const conditions={version:1,query:'',channels:['instagram','email'],statuses:['unread','in_progress','on_hold','resolved'],assignees:[],unread:'all',quickFilter:'all',messageTypes:[],receivedFrom:'2026-12-12T12:01:00+09:00',receivedTo:'2026-12-12T12:02:00+09:00',sort:'newest',due:'all'};
  const created=await app().request('/api/inbox/saved-views?lineAccountId=a',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'3媒体検索',conditions})});
  expect(created.status).toBe(201);
  const res=await app().request('/api/inbox/saved-views?lineAccountId=a'); expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({data:[{conditions:{channels:['instagram','email']},matchCount:2}]});
});


it.each([
  ['admin','full',null,'all',null,true],
  ['admin','full',null,'accounts',null,false],
  ['staff','full','hq_operator','all',null,true],
  ['staff','read_only','hq_viewer','all',null,true],
  ['staff','full',null,'all',null,false],
  ['staff','full','hq_operator','all','a',false],
] as const)('実認証の共有メール境界: %s/%s/%s/%s/%s',async(role,access,bundle,scope,assigned,allowed)=>{
  db.raw.prepare(`INSERT INTO staff_members(id,name,role,access_level,role_bundle,account_scope,assigned_line_account_id,api_key,permission_keys,view_permission_keys) VALUES('actor','見本',?,?,?,?,?,'actor-key','["/chats"]','["/chats"]')`).run(role,access,bundle,scope,assigned);
  const target=new Hono<Env>(); target.use('*',authMiddleware); target.route('/',chats); target.route('/',supportInbox);
  const request=(path:string,method='GET')=>target.request(path,{method,headers:{Authorization:'Bearer actor-key','Content-Type':'application/json'},...(method==='POST'?{body:'{}'}:{})},{DB:db.db} as Env['Bindings']);
  for(const path of ['/api/support/inbox?channel=email','/api/support/email/threads/shared','/api/operators?channel=email']) {
    const res=await request(path); expect(res.status).toBe(allowed?200:403);
  }
  const read=await request('/api/support/email/threads/shared/read','POST'); expect(read.status).toBe(allowed?200:403);
  if(!allowed || access==='read_only') {
    expect((await request('/api/support/email/threads/shared/reply','POST')).status).toBe(403);
    expect((await request('/api/support/email/read-all','POST')).status).toBe(403);
  }
});

it('最新の送信時刻は古い受信に巻き戻らない',async()=>{
  line('line','2026-12-12T03:00:00Z');
  db.raw.exec("INSERT INTO messages_log(id,friend_id,direction,message_type,content,created_at) VALUES('sent','line','outgoing','text','返信','2026-12-12T04:00:00Z')");
  ig('ig','2026-12-12T03:30:00Z');
  const body=await list(); expect(body.data[0].id).toBe('line');
  expect(Date.parse((body.data[0] as Row & {lastActivityAt:string}).lastActivityAt)).toBe(Date.parse('2026-12-12T04:00:00Z'));
});
