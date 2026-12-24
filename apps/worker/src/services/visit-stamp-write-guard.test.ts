import {describe,it,expect,beforeEach,afterEach} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard} from './visit-stamps.js';
import {saveStampCardWithNextTier,STAMP_CHAIN_LIMIT} from './visit-stamp-definition-save.js';
import type {VisitStampSettings} from '@line-crm/shared';

/*
 * 保存の瞬間の条件（stampWriteGuard）を、条件×割り込みのタイミング×3つの口の表で試す（実 SQLite・batch はトランザクション）。
 * 割り込みのタイミング：検査の前（保存の前の確かめで理由つきで断る）／検査の後・batch の前（先頭の文の条件で何も書かずに 409）。
 */
const tenant='00000000-0000-4000-8000-000000000001';
const base:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:1,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'特典',stamps:1}]};
const ms:VisitStampSettings={...base,slotCount:10};
let f:SqliteD1;
beforeEach(()=>{
 f=createTestD1({now:()=>new Date()});
 for(const a of ['shop','other'])f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id) VALUES(?,?,?,'unused','token',?,?)").run(a,a,a,tenant,'login-'+a);
});
afterEach(()=>{f.raw.close();});

/** 検査の後・batch の前に割り込む。 */
function interrupting(before:()=>Promise<unknown>|void):D1Database{
 let done=false;
 return new Proxy(f.db,{get(target,key){
  if(key==='batch')return async(statements:D1PreparedStatement[])=>{if(!done){done=true;await before();}return target.batch(statements);};
  const value=(target as unknown as Record<PropertyKey,unknown>)[key];return typeof value==='function'?(value as (...x:unknown[])=>unknown).bind(target):value;
 }});
}
const settingsOf=(milestone:boolean,next?:string):VisitStampSettings=>({...(milestone?ms:base),...(next?{completion:'next_card' as const,nextCardId:next}:{})});
type Made={id:string;version:number;milestone:boolean};
async function make(name:string,milestone=false,accountIds=['shop']):Promise<Made>{
 const c=await saveStampCard(f.db,tenant,{name,accountIds,active:true,expectedVersion:0,settings:settingsOf(milestone),...(milestone?{rewardRule:'milestone' as const}:{})});
 return {id:c.id,version:c.version,milestone};
}
/** 今の版でもう一度保存する（割り込み・検査の前に使う）。 */
async function resave(card:Made,over:{active?:boolean;accountIds?:string[];next?:string;name?:string}){
 const now=f.raw.prepare('SELECT c.version FROM visit_stamp_cards c JOIN visit_stamp_cards o ON COALESCE(c.series_id,c.id)=COALESCE(o.series_id,o.id) AND c.is_current=1 WHERE o.id=?').get(card.id) as {version:number};
 return saveStampCard(f.db,tenant,{name:over.name??'もう一度保存した',accountIds:over.accountIds??['shop'],active:over.active??true,expectedVersion:now.version,settings:settingsOf(card.milestone,over.next),...(card.milestone?{rewardRule:'milestone' as const}:{})},card.id);
}
/** start から長さ length の鎖にする（start→k2→…→k{length}）。50 枚を超える鎖は保存の口では作れないので、表へ直接書く。末尾の id を返す。 */
function chainFrom(start:string,length:number):string {
 let tail=start;
 for(let i=2;i<=length;i++){
  const id=crypto.randomUUID();
  f.raw.prepare('INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active) VALUES(?,?,?,?,1)').run(id,tenant,`鎖${i}`,JSON.stringify(base));
  f.raw.prepare("INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES(?,'shop')").run(id);
  linkRaw(tail,id);tail=id;
 }
 return tail;
}
function linkRaw(from:string,to:string){f.raw.prepare("UPDATE visit_stamp_cards SET settings_json=json_set(settings_json,'$.completion','next_card','$.nextCardId',?) WHERE id=? OR (series_id=? AND is_current=1)").run(to,from,from);}

/** 3つの口（それぞれ新しいカードの時も）。A（またはX）→C をつなぐ保存。added は保存で鎖に入る枚数。 */
type Path={name:string;milestone:boolean;added:number;hasOwn:boolean;run:(db:D1Database,a:Made|null,c:Made)=>Promise<unknown>;made:()=>number};
const named=(name:string)=>(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_cards WHERE name=?').get(name) as {n:number}).n;
const PATHS:Path[]=[
 {name:'残高の決まりの保存（既にあるカード）',milestone:false,added:1,hasOwn:true,made:()=>named('A を保存'),
  run:(db,a,c)=>saveStampCard(db,tenant,{name:'A を保存',accountIds:['shop'],active:true,expectedVersion:a!.version,settings:settingsOf(false,c.id)},a!.id)},
 {name:'残高の決まりの保存（新しいカード）',milestone:false,added:1,hasOwn:false,made:()=>named('X を作る'),
  run:(db,_a,c)=>saveStampCard(db,tenant,{name:'X を作る',accountIds:['shop'],active:true,expectedVersion:0,settings:settingsOf(false,c.id)})},
 {name:'紙のカードの決まりの保存（既にあるカード）',milestone:true,added:1,hasOwn:true,made:()=>named('A を保存'),
  run:(db,a,c)=>saveStampCard(db,tenant,{name:'A を保存',rewardRule:'milestone',accountIds:['shop'],active:true,expectedVersion:a!.version,settings:settingsOf(true,c.id)},a!.id)},
 {name:'新しいカードと次の種類を一緒に作る',milestone:false,added:2,hasOwn:false,made:()=>named('A を保存')+named('次の種類'),
  run:(db,_a,c)=>saveStampCardWithNextTier(db,tenant,{newId:crypto.randomUUID()},{name:'A を保存',accountIds:['shop'],active:true,expectedVersion:0,settings:{...base,tier:'normal',completion:'next_card',nextCardId:null,upgradeAfterGoals:1}},
   {name:'次の種類',accountIds:['shop'],active:true,expectedVersion:0,settings:{...base,tier:'silver',completion:'next_card',nextCardId:c.id}})},
 {name:'紙のカードの決まりの保存（新しいカード）',milestone:true,added:1,hasOwn:false,made:()=>named('X を作る'),
  run:(db,_a,c)=>saveStampCard(db,tenant,{name:'X を作る',rewardRule:'milestone',accountIds:['shop'],active:true,expectedVersion:0,settings:settingsOf(true,c.id)})},
 {name:'次の種類の口',milestone:false,added:2,hasOwn:true,made:()=>named('A を保存')+named('次の種類'),
  run:(db,a,c)=>saveStampCardWithNextTier(db,tenant,{id:a!.id},{name:'A を保存',accountIds:['shop'],active:true,expectedVersion:a!.version,settings:{...base,tier:'normal',completion:'next_card',nextCardId:null,upgradeAfterGoals:1}},
   {name:'次の種類',accountIds:['shop'],active:true,expectedVersion:0,settings:{...base,tier:'silver',completion:'next_card',nextCardId:c.id}})},
];
/** 条件。break は条件を崩す操作、status・message は検査の前に崩した時の断り方。 */
type Cond={name:string;status:number;message:RegExp;milestone?:{status:number;message:RegExp};only?:(p:Path)=>boolean;setup?:(ctx:Ctx)=>void;break:(ctx:Ctx)=>Promise<unknown>|void};
type Ctx={a:Made|null;c:Made;path:Path;tail?:string};
const CONDS:Cond[]=[
 {name:'つなぐ先を止める',status:400,message:/同じ店舗で使える有効なカード/,break:({c})=>resave(c,{active:false})},
 {name:'つなぐ先の店を外す',status:400,message:/同じ店舗で使える有効なカード/,break:({c})=>resave(c,{accountIds:['other']})},
 {name:'つなぐ先を在らなくする（別のテナントへ移る）',status:400,message:/同じ店舗で使える有効なカード/,milestone:{status:404,message:/カードが見つかりません/},break:({c})=>{f.raw.exec("INSERT OR IGNORE INTO tenants(id,name) VALUES('t-other','別')");f.raw.prepare("UPDATE visit_stamp_cards SET tenant_id='t-other' WHERE id=? OR series_id=?").run(c.id,c.id);}},
 {name:'循環にする（C→A）',status:400,message:/循環/,only:p=>p.hasOwn,break:({a,c})=>resave(c,{next:a!.id})},
 {name:`鎖を ${STAMP_CHAIN_LIMIT} 枚から1枚伸ばす`,status:400,message:new RegExp(`${STAMP_CHAIN_LIMIT} 枚まで`),
  setup:(ctx)=>{ctx.tail=chainFrom(ctx.c.id,STAMP_CHAIN_LIMIT-ctx.path.added);},break:(ctx)=>{ctx.tail=chainFrom(ctx.tail!,2);}},
 {name:'元カードの版が進む',status:409,message:/更新されました|ほかで変わりました/,only:p=>p.hasOwn,break:({a})=>resave(a!,{name:'ほかで変えた'})},
 {name:'店を閉じる',status:403,message:/指定した店舗は使えません/,break:()=>{f.raw.prepare("UPDATE line_accounts SET archived_at='2026-12-24' WHERE id='shop'").run();}},
 {name:'ほかのカードが同じ先を指す',status:409,message:/別のカードからも使われています/,only:p=>p.milestone,break:async({c})=>{const b=await make('B',true);await resave(b,{next:c.id});}},
];

describe.each(PATHS)('$name',(path)=>{
 const prepare=async():Promise<Ctx>=>{
  const a=path.hasOwn?await make('A',path.milestone):null;const c=await make('C',path.milestone);
  return {a,c,path};
 };
 const unchanged=(ctx:Ctx,before:{a?:unknown})=>{
  expect(path.made()).toBe(0);
  if(ctx.a)expect(f.raw.prepare('SELECT name,version,settings_json FROM visit_stamp_cards WHERE id=?').get(ctx.a.id)).toEqual(before.a);
 };
 it('崩さなければ通る（対照）',async()=>{
  const ctx=await prepare();
  for(const cond of CONDS)if(cond.setup&&(!cond.only||cond.only(path)))cond.setup(ctx);
  await expect(path.run(f.db,ctx.a,ctx.c)).resolves.toBeTruthy();
  expect(path.made()).toBeGreaterThan(0);
 });
 for(const cond of CONDS.filter(c=>!c.only||c.only(path))){
  it(`${cond.name}：検査の前なら理由つきで断り、何も書かない`,async()=>{
   const ctx=await prepare();cond.setup?.(ctx);await cond.break(ctx);
   const before={a:ctx.a?f.raw.prepare('SELECT name,version,settings_json FROM visit_stamp_cards WHERE id=?').get(ctx.a.id):undefined};
   // 紙のカードの口は、つなぐ先の id を系列の id にそろえる読み取りで、無いカードを先に 404 にする。
   const want=(path.milestone&&cond.milestone)||cond;
   await expect(path.run(f.db,ctx.a,ctx.c)).rejects.toMatchObject({status:want.status,message:expect.stringMatching(want.message)});
   unchanged(ctx,before);
  });
  it(`${cond.name}：検査の後・batch の前でも、先頭の文の条件で何も書かずに 409`,async()=>{
   const ctx=await prepare();cond.setup?.(ctx);
   let before:{a?:unknown}={};
   const db=interrupting(async()=>{await cond.break(ctx);before={a:ctx.a?f.raw.prepare('SELECT name,version,settings_json FROM visit_stamp_cards WHERE id=?').get(ctx.a.id):undefined};});
   await expect(path.run(db,ctx.a,ctx.c)).rejects.toMatchObject({status:409});
   unchanged(ctx,before);
  });
 }
});

describe('反対側：誰かの次のカードになっているカードの保存',()=>{
 for(const milestone of [false,true]){
  const kind=milestone?'紙のカード':'残高';
  it(`${kind}：A→C の時、C の店から A の店を外す保存は理由つきで断る。店を足す・止めるは通る（停止中の次の種類は今の決まりで認める）`,async()=>{
   const a=await make('A',milestone);const c=await make('C',milestone);await resave(a,{next:c.id});
   await expect(resave(c,{accountIds:['other']})).rejects.toMatchObject({status:400,message:expect.stringMatching(/ほかのカードの次のカード/)});
   await expect(resave(c,{accountIds:['shop','other']})).resolves.toBeTruthy();
   await expect(resave(c,{active:false})).resolves.toBeTruthy();
  });
  it(`${kind}：C の店を外す保存の検査の後に A が C をつなぐと、C の保存は何も書かずに 409`,async()=>{
   const a=await make('A',milestone);const c=await make('C',milestone);
   const now=f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(c.id) as {version:number};
   const db=interrupting(()=>resave(a,{next:c.id}));
   await expect(saveStampCard(db,tenant,{name:'店を外す',accountIds:['other'],active:true,expectedVersion:now.version,settings:settingsOf(milestone),...(milestone?{rewardRule:'milestone' as const}:{})},c.id)).rejects.toMatchObject({status:409});
   expect(named('店を外す')).toBe(0);
  });
  it(`${kind}：止めている A がつないでいる時は、C の店を外してよい`,async()=>{
   const a=await make('A',milestone);const c=await make('C',milestone);await resave(a,{next:c.id});await resave(a,{next:c.id,active:false});
   await expect(resave(c,{accountIds:['other']})).resolves.toBeTruthy();
  });
 }
});

describe(`鎖の長さの境目（保存するカードを含めて ${STAMP_CHAIN_LIMIT} 枚まで）`,()=>{
 for(const path of PATHS.filter(p=>!p.milestone)){
  for(const total of [STAMP_CHAIN_LIMIT-1,STAMP_CHAIN_LIMIT,STAMP_CHAIN_LIMIT+1,STAMP_CHAIN_LIMIT+2]){
   it(`${path.name}：合わせて ${total} 枚は${total<=STAMP_CHAIN_LIMIT?'通る':'断る'}`,async()=>{
    const a=path.hasOwn?await make('A'):null;const c=await make('C');chainFrom(c.id,total-path.added);
    if(total<=STAMP_CHAIN_LIMIT)await expect(path.run(f.db,a,c)).resolves.toBeTruthy();
    else await expect(path.run(f.db,a,c)).rejects.toMatchObject({status:400,message:`次のカードのつながりは ${STAMP_CHAIN_LIMIT} 枚までです`});
   });
  }
 }
});
