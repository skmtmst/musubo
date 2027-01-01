import { mileageSnapshotSql } from '../features/identity/index.js';

type Lot = {id:string;key:string;remaining:number;status:string;expires:string|null};
type Snapshot = {balances?:[string,string,string,number,number,number][];ledger:{n:number;last:number|null};fills:{id:string;metadata:string}[];lots:(Lot|[string,number,number,string,string|null])[];keys?:string[];wallets:{program:string;key:string;available:number;pending:number}[]};
function lots(snapshot:Snapshot):Lot[] {
  return snapshot.lots.map(lot => Array.isArray(lot) ? {id:lot[0],key:snapshot.keys![lot[1]],remaining:lot[2],status:lot[3],expires:lot[4]} : lot);
}
export async function prepareMergedPersonMileage(db:D1Database, uid:string, friendId:string, tenant:string) {
  const record = await db.prepare(`SELECT e.before_json,e.after_json FROM identity_events e
    JOIN friend_identity_links l ON l.candidate_id=e.candidate_id AND l.user_id=e.user_id
    WHERE l.friend_id=? AND l.user_id=? AND l.unlinked_at IS NULL AND e.tenant_id=?
      AND e.event_type='link' AND e.before_json IS NOT NULL AND e.after_json IS NOT NULL
    ORDER BY e.occurred_at DESC,e.rowid DESC LIMIT 1`).bind(friendId,uid,tenant).first<{before_json:string;after_json:string}>();
  const linked = await db.prepare('SELECT COUNT(*) AS n FROM friends WHERE user_id=?').bind(uid).first<{n:number}>();
  // 現在の全体像は書き込み直前の競合検査だけに使い、復元できるかは外す友だちの分で判断する。
  const current = await db.prepare(mileageSnapshotSql()).bind(uid,friendId,friendId).first<{snapshot:string}>();
  const guard = `(${mileageSnapshotSql()})=?`;
  const binds:unknown[] = [uid,friendId,friendId,current!.snapshot];
  const snapshot = JSON.parse(current!.snapshot) as Snapshot;
  const original = record ? JSON.parse(record.after_json) as Snapshot : null;
  const ledger = await db.prepare(`SELECT id,program_id,status,amount,rowid AS ordinal,metadata FROM mileage_ledger
    WHERE beneficiary_friend_id=? AND (beneficiary_user_id=? OR beneficiary_user_id IS NULL) ORDER BY rowid`)
    .bind(friendId,uid).all<{id:string;program_id:string;status:string;amount:number;ordinal:number;metadata:string|null}>();
  const oldRows = ledger.results.filter(row=>row.ordinal <= (original?.ledger.last ?? 0));
  const ids = new Set(oldRows.map(row=>row.id));
  const relevant = (s:Snapshot) => lots(s).filter(lot=>ids.has(lot.id)).map(({key:_key,...rest})=>rest);
  const fills = (s:Snapshot) => s.fills.filter(row=>ids.has(row.id));
  const notMoved = original !== null && oldRows.length===ledger.results.length
    && JSON.stringify(relevant(original))===JSON.stringify(relevant(snapshot))
    && JSON.stringify(fills(original))===JSON.stringify(fills(snapshot))
    && (!original.balances || JSON.stringify(original.balances.filter(row=>row[0]===friendId))===JSON.stringify(snapshot.balances?.filter(row=>row[0]===friendId)));
  const amounts = new Map<string,{available:number;pending:number}>();
  for (const row of oldRows) {
    const amount = amounts.get(row.program_id) ?? {available:0,pending:0};
    if(row.status==='available') amount.available += row.amount;
    if(row.status==='pending') amount.pending += row.amount;
    amounts.set(row.program_id,amount);
  }
  const positions = await db.prepare(`SELECT l.program_id,l.status,l.remaining_amount,l.ledger_entry_id FROM mileage_grant_lots l WHERE beneficiary_key=?`).bind('user:'+uid).all<{program_id:string;status:string;remaining_amount:number;ledger_entry_id:string}>();
  const debts = (rows:{program_id:string;metadata:string|null}[],program:string) => rows.filter(row=>row.program_id===program).reduce((n,row)=>{
    const m=JSON.parse(row.metadata || '{}');
    return n+Math.max(0,Number(m?.lotShortfall || 0)-Number(m?.lotShortfallReturned || 0));
  },0);
  const allLedger=await db.prepare('SELECT program_id,metadata FROM mileage_ledger WHERE beneficiary_user_id=?').bind(uid).all<{program_id:string;metadata:string|null}>();
  const programs=new Set([...amounts.keys(),...positions.results.map(row=>row.program_id),...allLedger.results.map(row=>row.program_id)]);
  const consistent=[...programs].every(program=>{
    const own=amounts.get(program) ?? {available:0,pending:0};
    const volume=(status:string,ownOnly:boolean)=>positions.results.filter(row=>row.program_id===program && row.status===status && (!ownOnly || ids.has(row.ledger_entry_id))).reduce((n,row)=>n+row.remaining_amount,0);
    const ownDebt=debts(oldRows,program);
    const restDebt=debts(allLedger.results,program)-ownDebt;
    const balances=snapshot.balances?.filter(row=>row[1]===program) ?? [];
    const balance=(status:string)=>balances.filter(row=>row[2]===status).reduce((n,row)=>n+row[5],0);
    const wallet=snapshot.wallets.find(row=>row.program===program && row.key==='user:'+uid);
    return balance('available')===(wallet?.available ?? 0) && balance('pending')===(wallet?.pending ?? 0)
      && own.pending>=0
      && own.available===volume('available',true)-ownDebt
      && balance('pending')-own.pending>=0
      && balance('available')-own.available===volume('available',false)-volume('available',true)-restDebt;
  });
  const unchanged=notMoved && consistent;
  const total = [...amounts.values()].reduce((n,a)=>n+a.available+a.pending,0);
  const visible = await db.prepare(`SELECT program_id,
    COALESCE(SUM(CASE WHEN status='available' THEN amount ELSE 0 END),0) AS n,
    COALESCE(SUM(CASE WHEN status='pending' THEN amount ELSE 0 END),0) AS p
    FROM mileage_ledger WHERE beneficiary_user_id=? GROUP BY program_id`).bind(uid)
    .all<{program_id:string;n:number;p:number}>();
  const pending = await db.prepare("SELECT 1 FROM mileage_grant_lots WHERE beneficiary_key=? AND status='pending' AND remaining_amount>0 LIMIT 1").bind('user:'+uid).first();
  // 失効した山は「減らす」で操作できないので、最後に残る使える量から外す。
  // 使える分と確定待ち、プログラム同士を相殺して解除を通さない。
  const expired = await db.prepare(`SELECT program_id,SUM(remaining_amount) AS total,
      SUM(CASE WHEN ledger_entry_id IN (SELECT value FROM json_each(?)) THEN remaining_amount ELSE 0 END) AS own
    FROM mileage_grant_lots WHERE beneficiary_key=? AND status='available' AND remaining_amount>0
      AND expires_at IS NOT NULL AND (julianday(expires_at) IS NULL OR julianday(expires_at)<=julianday(?)) GROUP BY program_id`)
    .bind(JSON.stringify([...ids]),'user:'+uid,new Date().toISOString()).all<{program_id:string;total:number;own:number}>();
  const expiredByProgram=new Map(expired.results.map(row=>[row.program_id,row]));
  const hasPending = visible.results.some(row=>row.p>0) || Boolean(pending);
  const residualPrograms = visible.results.map(row=>{
    const own=unchanged ? amounts.get(row.program_id) : undefined;
    const expired=expiredByProgram.get(row.program_id);
    return {program_id:row.program_id,n:row.n-(own?.available ?? 0)-(expired?.total ?? 0)+(unchanged ? expired?.own ?? 0 : 0),p:row.p-(own?.pending ?? 0)};
  }).filter(row=>row.n!==0 || row.p!==0);
  const unadjustableProgram = residualPrograms.some(row=>row.program_id!=='default');
  const lastBlocked = linked?.n===1 && (residualPrograms.length>0 || (!unchanged && Boolean(pending)));
  return {guard,binds,hasOthers:Number(linked?.n)>1,record:!!record,notMoved,hasLedger:ledger.results.length>0,unchanged,lastBlocked,unadjustableProgram,total,hasDebt:residualPrograms.some(row=>row.n<0),hasPositiveResidual:residualPrograms.some(row=>row.n>0 || row.p>0) || Boolean(pending),pending:hasPending,
    restore:(won:string,wonBinds:unknown[]):D1PreparedStatement[]=> {
      if(!unchanged) return [];
      const statements = [db.prepare(`UPDATE mileage_ledger SET beneficiary_user_id=NULL,metadata=json_remove(metadata,'$._identityMileageMove')
        WHERE beneficiary_friend_id=? AND beneficiary_user_id=? AND ${won}`).bind(friendId,uid,...wonBinds),
      db.prepare(`UPDATE mileage_grant_lots SET beneficiary_key=? WHERE ledger_entry_id IN (SELECT value FROM json_each(?)) AND beneficiary_key=? AND ${won}`)
        .bind('friend:'+friendId,JSON.stringify([...ids]),'user:'+uid,...wonBinds)];
      for(const [program,amount] of amounts) {
        statements.push(db.prepare(`UPDATE mileage_wallets SET available=available-?,pending=pending-?,version=version+1
          WHERE program_id=? AND beneficiary_key=? AND ${won}`).bind(amount.available,amount.pending,program,'user:'+uid,...wonBinds),
        db.prepare(`INSERT INTO mileage_wallets(program_id,beneficiary_key,beneficiary_friend_id,available,pending,version)
          SELECT ?,?,?,?,?,1 WHERE ${won} ON CONFLICT(program_id,beneficiary_key) DO UPDATE SET available=excluded.available,pending=excluded.pending,version=mileage_wallets.version+1`)
          .bind(program,'friend:'+friendId,friendId,amount.available,amount.pending,...wonBinds));
      }
      return statements;
    }};
}
