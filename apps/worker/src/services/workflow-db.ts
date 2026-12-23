import {
  claimWorkflowStep,ensureWorkflowStep,failWorkflowStep,getWorkflowStep,finishWorkflowStep,
  workflowFence,workflowJson,type WorkflowStepRef,
} from '@line-crm/db';

import { WorkflowDeferred } from './workflow-error.js';
import { classifySingleStatement } from './incoming-webhook-fenced-db.js';

const aliasesForDb=new WeakMap<D1Database,Map<string,string>>();
const rawForDb=new WeakMap<D1Database,D1Database>();
/** 友だちの照会（packages/db の friend-account-identity.ts）が SQL の末尾に付ける印。 */
const FRIEND_IDENTITY_READ='/* workflow:friend-identity */';
const FRIEND_INSERT=/^\s*INSERT\s+(OR\s+IGNORE\s+)?INTO\s+friends\b/i;
/** 未割当の行の引き当て（ensureFriendFromWebhookUser）と、登録済みの行の更新（upsertFriend）。どちらも最後の ? が行の ID。 */
const FRIEND_CLAIM=/^\s*UPDATE\s+friends\s+SET\s+line_account_id\s*=\s*\?\s*,\s*updated_at\s*=\s*\?\s+WHERE\s+id\s*=\s*\?(?=\s+AND\s+line_account_id\s+IS\s+NULL\b)/i;
const FRIEND_REGISTER=/^\s*UPDATE\s+friends\s+SET\s+display_name\s*=\s*\?[\s\S]*?\bline_account_id\s*=\s*COALESCE\(line_account_id,\s*\?\)[\s\S]*?\bWHERE\s+id\s*=\s*\?/i;
/** 同じ人が既に友だちに居る時の一意制約の違反。D1 には符号が無いため、SQLite と共通の文で見分ける。 */
const FRIEND_CONFLICT=/UNIQUE constraint failed: ((?:friends\.line_account_id, )?friends\.line_(?:platform_)?user_id)(?![\w,])/;
/** 送信直前の最新状態は、再生される SQL 計画とは別に読み取る。 */
export function rawWorkflowDb(db:D1Database):D1Database { return rawForDb.get(db) ?? db; }
export function normalizeWorkflowResult<T>(db:D1Database,value:T):T{
  const aliases=aliasesForDb.get(db);
  return JSON.parse(JSON.stringify(value ?? null,(_key,item)=>typeof item==='string'?(aliases?.get(item) ?? item):item)) as T;
}
/** 読取で処理計画を固定し、各書込と SQL の受領票を原子的に確定する。 */
export function workflowMutationDb(db:D1Database,root:WorkflowStepRef,owner:string,prefix:string):D1Database {
  let writes=0,reads=0;
  const aliases=new Map<string,string>();
  const storedFriends=new Set<string>();
  let conflict:{ref:WorkflowStepRef;columns:string}|null=null;
  const originals=new WeakMap<D1PreparedStatement,{sql:string;args:unknown[]}>();
  const mapped=(args:unknown[])=>args.map(arg=>typeof arg==='string'?(aliases.get(arg) ?? arg):arg);
  /**
   * 友だちの追加が「既に居る」と衝突したら、続きの更新が確定する時に、衝突を追加の工程の結果として残す。
   * やり直しでも同じ衝突を返すので、呼び出し側は同じ順で読み直して更新へ進める。続きへ進めない時は失敗のまま残す。
   */
  const settleConflict=(items:Array<{sql:string}>)=>{
    const found=conflict;conflict=null;
    if(!found || items.length!==1 || !FRIEND_REGISTER.test(items[0]!.sql))return [];
    return [db.prepare(`UPDATE workflow_steps SET status='succeeded',result_json=?,error_code=NULL,next_attempt_at=NULL,updated_at=?
      WHERE scope_id=? AND process_kind=? AND subject_id=? AND step_key=? AND status='failed'`)
      .bind(workflowJson({conflict:found.columns}),Date.now(),found.ref.scopeId,found.ref.processKind,found.ref.subjectId,found.ref.stepKey)];
  };
  const execute=async(items:Array<{sql:string;args:unknown[]}>)=>{
    const ref={...root,stepKey:`${prefix}:sql:${writes++}`};
    if(items.some(item=>/\b(channel_access_token|channel_secret|reply_token|password|api_key)\b/i.test(item.sql)))
      throw new Error('workflow_secret_write_unsupported');
    const previous=await ensureWorkflowStep(db,ref,{maxAttempts:50,input:items});
    const plan=JSON.parse(previous.input_json!) as Array<{sql:string;args:unknown[]}>;
    if(plan.length!==items.length || plan.some((item,i)=>item.sql!==items[i]!.sql))throw new Error('workflow_plan_changed');
    // INSERT 前に作る一時 UUID を再試行でも同じ保存 ID に対応させ、後続の照会先を変えない。
    for(let i=0;i<items.length;i++)for(let j=0;j<items[i]!.args.length;j++){
      const current=items[i]!.args[j],original=plan[i]!.args[j];
      if(typeof current==='string' && typeof original==='string' && current!==original
        && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(current) && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(original)){
        // 保存済みの友だちの ID は一時 UUID ではない。読み替えると、別の店の友だちへ書くことがある。
        if(storedFriends.has(current))throw new Error('workflow_plan_changed');
        aliases.set(current,original);
      }
    }
    const settled=settleConflict(items);
    if(previous.status==='succeeded'){
      const result=JSON.parse(previous.result_json!) as D1Result[]|{conflict:string};
      if(!Array.isArray(result))throw new Error(`UNIQUE constraint failed: ${result.conflict}`);
      if(settled.length)await db.batch([workflowFence(db,root,owner),...settled]);
      return result;
    }
    const claimed=await claimWorkflowStep(db,ref);
    if(!claimed)throw new WorkflowDeferred((await getWorkflowStep(db,ref))?.status ?? 'busy');
    try{
      const statements=[workflowFence(db,root,owner),workflowFence(db,ref,claimed.lease_owner!),
        db.prepare(`UPDATE workflow_steps SET result_json='[]' WHERE scope_id=? AND process_kind=? AND subject_id=? AND step_key=?`)
          .bind(ref.scopeId,ref.processKind,ref.subjectId,ref.stepKey)];
      for(const item of plan){
        statements.push(db.prepare(item.sql).bind(...mapped(item.args)),db.prepare(`UPDATE workflow_steps SET result_json=json_insert(result_json,'$[#]',
          json_object('meta',json_object('changes',changes(),'last_row_id',last_insert_rowid())))
          WHERE scope_id=? AND process_kind=? AND subject_id=? AND step_key=?`).bind(ref.scopeId,ref.processKind,ref.subjectId,ref.stepKey));
      }
      statements.push(db.prepare(`UPDATE workflow_steps SET status='succeeded',lease_owner=NULL,lease_expires_at=NULL,updated_at=?
        WHERE scope_id=? AND process_kind=? AND subject_id=? AND step_key=? AND lease_owner=?`)
        .bind(Date.now(),ref.scopeId,ref.processKind,ref.subjectId,ref.stepKey,claimed.lease_owner),...settled);
      const results=await db.batch(statements);
      return plan.map((_item,i)=>results[3+2*i]!);
    }catch(error){await failWorkflowStep(db,ref,claimed.lease_owner!,{delayMs:0});
      const columns=items.length===1 && FRIEND_INSERT.test(items[0]!.sql)?String(error).match(FRIEND_CONFLICT)?.[1]:undefined;
      if(columns)conflict={ref,columns};
      throw error;
    }
  };
  /**
   * 友だちの照会は、行を足す・引き当てると次から答えが変わる。答えは控えず、記録済みの次の書込から当時の答えを戻す。
   * 次の書込が友だちの追加なら「いなかった」、未割当の引き当てなら「その行が未割当だった」。記録が無ければいまの値を使う。
   * 書こうとした行がいま自店の物でなければ、中身は返さず、その ID と「未割当」だけを返す。
   */
  const readFriendIdentity=async(statement:D1PreparedStatement)=>{
    const next=await getWorkflowStep(db,{...root,stepKey:`${prefix}:sql:${writes}`});
    const planned=(JSON.parse(next?.input_json ?? '[]') as Array<{sql:string;args:unknown[]}>)[0];
    if(planned && FRIEND_INSERT.test(planned.sql))return null;
    const row=await statement.first<{id:string;line_account_id:string|null}>();
    const claim=planned?.sql.match(FRIEND_CLAIM)?.[0],target=claim ?? planned?.sql.match(FRIEND_REGISTER)?.[0];
    if(planned && target){
      const id=planned.args[target.split('?').length-2];
      if(row?.id!==id)return {id,line_account_id:null};
      if(claim)return {...row,line_account_id:null};
    }
    if(row)storedFriends.add(row.id);
    return row;
  };
  const read=async(sql:string,args:unknown[],method:'first'|'all',column?:string)=>{
    const statement=db.prepare(sql).bind(...mapped(args));
    if(method==='first' && column===undefined && sql.trimEnd().endsWith(FRIEND_IDENTITY_READ))return readFriendIdentity(statement);
    // 資格情報は常に現在値を使い、アカウントや秘密値を含む問い合わせを写しやキャッシュへ残さない。
    if(/\b(line_accounts|.*credentials.*|.*secrets.*|.*tokens.*|staff_sessions)\b/i.test(sql))return column===undefined?statement[method]():statement.first(column);
    const ref={...root,stepKey:`${prefix}:read:${reads++}`};
    const previous=await ensureWorkflowStep(db,ref,{maxAttempts:50});
    if(previous.status==='succeeded')return JSON.parse(previous.result_json ?? 'null');
    const claimed=await claimWorkflowStep(db,ref);
    if(!claimed)throw new WorkflowDeferred('read_busy');
    try{
      const result=column===undefined?await statement[method]():await statement.first(column);
      workflowJson(result);
      await finishWorkflowStep(db,ref,claimed.lease_owner!,{result,statements:[workflowFence(db,root,owner)]});return result;
    }catch(error){await failWorkflowStep(db,ref,claimed.lease_owner!,{delayMs:0});throw error;}
  };
  const wrap=(sql:string,args:unknown[]=[]):D1PreparedStatement=>{
    const classified=classifySingleStatement(sql,{withAsMutation:true}),item=db.prepare(classified.sql);
    const proxy=new Proxy(item,{get(_target,key){
      if(key==='bind')return(...values:unknown[])=>wrap(classified.sql,values);
      if(key==='run')return async()=>(await execute([{sql:classified.sql,args}]))[0];
      if((key==='first'||key==='all') && classified.readOnly)return(column?:string)=>read(classified.sql,args,key,column);
      throw new Error(`workflow_statement_api_unsupported:${String(key)}`);
    }});
    originals.set(proxy,{sql:classified.sql,args});return proxy;
  };
  const wrapped=new Proxy(db,{get(_target,key){
    if(key==='prepare')return wrap;
    if(key==='batch')return(items:D1PreparedStatement[])=>{
      const plan=items.map(item=>{const original=originals.get(item);if(!original)throw new Error('workflow_foreign_statement');return original});
      if(plan.every(item=>classifySingleStatement(item.sql,{withAsMutation:true}).readOnly))return Promise.all(plan.map(item=>read(item.sql,item.args,'all')));
      if(plan.some(item=>classifySingleStatement(item.sql,{withAsMutation:true}).readOnly))throw new Error('workflow_mixed_batch_unsupported');
      return execute(plan);
    };
    throw new Error(`workflow_database_api_unsupported:${String(key)}`);
  }});
  aliasesForDb.set(wrapped,aliases);rawForDb.set(wrapped,db);return wrapped;
}
