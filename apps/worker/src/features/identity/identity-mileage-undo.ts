import { identityMileageRowIdsSql } from '@line-crm/db';

/** 名寄せの財布の移動を既存の履歴へ記録し、後続の利用がない場合だけ戻す。 */
export const mileageUndoMessage = '名寄せの後にマイルが動いたため、まとめて取り消せません。統合ユーザーの詳細で1人ずつ「解除する」を押し、マイルはマイル明細の「増やす」「減らす」で調整してください';

// 台帳は件数と末尾だけを記録する。行番号の全列挙を避け、山と財布は元の持ち主も保存する。
export function mileageSnapshotSql(compact = true): string {
  const ledgerScope = `ml.rowid IN (${identityMileageRowIdsSql('(SELECT uid FROM scope)', 'SELECT fa FROM scope UNION SELECT fb FROM scope')})`;
  // 山の持ち主は辞書の番号にし、同じ長い本人IDを山ごとに保存しない。
  const lotValue = compact
    ? "json_array(ledger_entry_id,CASE beneficiary_key WHEN 'user:'||uid THEN 0 WHEN 'friend:'||fa THEN 1 ELSE 2 END,remaining_amount,status,expires_at)"
    : "json_object('id',ledger_entry_id,'key',beneficiary_key,'remaining',remaining_amount,'status',status,'expires',expires_at)";
  return `WITH scope AS (SELECT ? AS uid, ? AS fa, ? AS fb)
    SELECT json_object(
      'friends', json((SELECT json_group_array(json_object('id',id,'uid',user_id)) FROM (SELECT id,user_id FROM friends,scope WHERE id IN (fa,fb) ORDER BY id))),
      'ledger', json((SELECT json_object('n',COUNT(*),'last',MAX(ml.rowid)) FROM mileage_ledger ml,scope WHERE ${ledgerScope})),
      'fills', json((SELECT json_group_array(json_object('id',id,'metadata',metadata)) FROM (SELECT ml.id,ml.metadata FROM mileage_ledger ml,scope WHERE ${ledgerScope} AND metadata LIKE '%lotShortfall%' ORDER BY id))),
      ${compact ? `'balances', json((SELECT json_group_array(json_array(beneficiary_friend_id,program_id,status,n,last,amount)) FROM (SELECT ml.beneficiary_friend_id,ml.program_id,ml.status,COUNT(*) AS n,MAX(ml.rowid) AS last,SUM(ml.amount) AS amount FROM mileage_ledger ml,scope WHERE ${ledgerScope} GROUP BY ml.program_id,ml.status,ml.beneficiary_friend_id ORDER BY ml.beneficiary_friend_id,ml.program_id,ml.status))),` : ''}
      ${compact ? "'keys', json_array('user:'||uid,'friend:'||fa,'friend:'||fb)," : ''}
      'lots', json((SELECT json_group_array(${lotValue}) FROM (SELECT * FROM mileage_grant_lots,scope WHERE beneficiary_key IN ('user:'||uid,'friend:'||fa,'friend:'||fb) ORDER BY ledger_entry_id))),
      'wallets', json((SELECT json_group_array(json_object('program',program_id,'key',beneficiary_key,'available',available,'pending',pending,'version',version)) FROM (SELECT * FROM mileage_wallets,scope WHERE beneficiary_key IN ('user:'||uid,'friend:'||fa,'friend:'||fb) ORDER BY program_id,beneficiary_key)))
    ) AS snapshot FROM scope`;

}

export function recordMileageBefore(db: D1Database, eventId: string, tenant: string, uid: string, candidate: string, friends: string[], actor: {id:string;name:string}, now: string, guard: string, binds: unknown[]): D1PreparedStatement {
  return db.prepare(`INSERT INTO identity_events(id,tenant_id,user_id,candidate_id,event_type,summary,before_json,actor_staff_id,actor_name,occurred_at,correlation_id)
    SELECT ?,?,?,?,'link','名寄せのマイル移動を記録しました',(${mileageSnapshotSql()}),?,?,?,? WHERE ${guard} AND (EXISTS(SELECT 1 FROM json_each((${mileageSnapshotSql()}),'$.balances') WHERE json_extract(value,'$[5]')<>0) OR EXISTS(SELECT 1 FROM mileage_grant_lots WHERE beneficiary_key IN (?,?,?) AND remaining_amount>0))`)
    .bind(eventId,tenant,uid,candidate,uid,...friends,actor.id,actor.name,now,eventId,...binds,uid,...friends,'user:'+uid,...friends.map(id=>'friend:'+id));
}

export async function prepareMileageUndo(db: D1Database, candidate: string, uid: string, friends: string[]): Promise<{guard:string;binds:unknown[];restore:(won:string, binds:unknown[])=>D1PreparedStatement[]}> {
  const record = await db.prepare(`SELECT id,before_json,after_json FROM identity_events WHERE candidate_id=? AND user_id=? AND event_type='link' AND before_json IS NOT NULL ORDER BY occurred_at DESC,rowid DESC LIMIT 1`)
    .bind(candidate,uid).first<{id:string;before_json:string;after_json:string}>();
  if (!record) {
    const guard = `NOT EXISTS(SELECT 1 FROM mileage_grant_lots WHERE beneficiary_key=? AND remaining_amount>0)`;
    return {guard,binds:['user:'+uid],restore:()=>[]};
  }
  return prepareMileageSnapshotUndo(db, record, uid, friends);
}

export function prepareMileageSnapshotUndo(db: D1Database, record: {id:string;before_json:string;after_json:string}, uid:string, friends:string[]) {
  // 自分の復元で条件が変わるため、判定のINSERTだけで検査し、残りはその判定の印で守る。
  const guard = `(${mileageSnapshotSql(Boolean(JSON.parse(record.after_json).keys))}) = ?`;
  const binds = [uid,...friends,record.after_json];
  return {guard,binds,restore:(won:string,wonBinds:unknown[])=> {
    const before = JSON.parse(record.before_json) as {friends:{id:string;uid:string|null}[];lots:{id:string;key:string}[];wallets:{program:string;key:string;available:number;pending:number}[]};
    const statements: D1PreparedStatement[]=[];
    for (const friend of before.friends) {
      statements.push(db.prepare(`UPDATE mileage_ledger INDEXED BY idx_mileage_ledger_friend SET beneficiary_user_id=NULL,metadata=json_remove(metadata,'$._identityMileageMove') WHERE program_id IN (SELECT id FROM mileage_programs) AND beneficiary_friend_id=? AND beneficiary_user_id=? AND json_extract(metadata,'$._identityMileageMove')=? AND ${won}`).bind(friend.id,uid,record.id,...wonBinds));
    }
    const compact = before as unknown as {keys?:string[];lots:unknown[]};
    const lots = JSON.stringify(compact.keys ? compact.lots.map(value => { const lot = value as [string,number]; return {id:lot[0],key:compact.keys![lot[1]]}; }) : before.lots);
    statements.push(db.prepare(`UPDATE mileage_grant_lots SET beneficiary_key=json_extract(original.value,'$.key') FROM json_each(?) AS original
      WHERE ledger_entry_id=json_extract(original.value,'$.id') AND ${won}`).bind(lots,...wonBinds));
    // 財布は元の額へ戻す。新設した本人の財布は行を残して0にする。
    statements.push(db.prepare(`UPDATE mileage_wallets SET available=0,pending=0,version=version+1 WHERE beneficiary_key=? AND ${won}`).bind('user:'+uid,...wonBinds));
    for (const wallet of before.wallets) {
      const user = wallet.key.startsWith('user:') ? wallet.key.slice(5) : null;
      const friend = wallet.key.startsWith('friend:') ? wallet.key.slice(7) : null;
      statements.push(db.prepare(`INSERT INTO mileage_wallets(program_id,beneficiary_key,beneficiary_user_id,beneficiary_friend_id,available,pending,version)
        SELECT ?,?,?,?,?,?,1 WHERE ${won} ON CONFLICT(program_id,beneficiary_key) DO UPDATE SET available=excluded.available,pending=excluded.pending,version=mileage_wallets.version+1`)
        .bind(wallet.program,wallet.key,user,friend,wallet.available,wallet.pending,...wonBinds));
    }
    return statements;
  }};
}
