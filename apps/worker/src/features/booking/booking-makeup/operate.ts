import {GapError} from '../../../services/gap-common.js';
import {actorFence,friendFence,requireMakeupActor,requireMakeupTest,type MakeupActor,type MakeupTestEnv} from './access.js';
import {assertChanged,clearAssertions} from '../booking-series.js';
import {commitManual,expiryOf,history,reasonOf,replay,type Credit} from './manual-common.js';
export async function operateMakeup(db:D1Database,env:MakeupTestEnv,a:string,actor:MakeupActor,id:string,key:string,body:Record<string,unknown>){
 requireMakeupTest(env);await requireMakeupActor(db,a,actor,true);
 const reason=reasonOf(body),action=body.action;
 if(!['extend','revoke'].includes(String(action)))throw new GapError('invalid_makeup_operation');
 if(!Number.isSafeInteger(body.expectedVersion)||Number(body.expectedVersion)<1)throw new GapError('expected_version_required');
 const expiry=action==='extend'?await expiryOf(db,body.expiresAt):null;
 const request=JSON.stringify({kind:action,creditId:id,expectedVersion:body.expectedVersion,expiresAt:expiry,reason});
 const credit=await db.prepare('SELECT * FROM booking_makeup_credits WHERE id=? AND line_account_id=?').bind(id,a).first<Credit>();
 if(!credit)throw new GapError('not_found',404);
 const previous=await replay(db,a,key,request,actor.id);if(previous)return previous;
 if(credit.status!=='open'||credit.version!==body.expectedVersion)throw new GapError('credit_unavailable',409);
 if(Date.parse(credit.expires_at)<=Date.now())throw new GapError('makeup_expired',409);
 if(expiry&&Date.parse(expiry)<=Date.parse(credit.expires_at))throw new GapError('expiry_must_extend');
 const after={...credit,expires_at:expiry??credit.expires_at,status:action==='revoke'?'revoked':'open',version:credit.version+1};
 const receipt=history(db,a,crypto.randomUUID(),id,credit.friend_id,String(action),key,request,credit.version,reason,actor.id,credit,after);
 const concurrent=await commitManual(db,a,key,request,actor.id,[actorFence(db,a,actor,true),friendFence(db,a,credit.friend_id),
  db.prepare(`UPDATE booking_makeup_credits SET expires_at=?,status=?,version=version+1 WHERE id=? AND line_account_id=? AND version=? AND status='open' AND julianday(expires_at)>julianday(?)`)
   .bind(after.expires_at,after.status,id,a,credit.version,new Date().toISOString()),assertChanged(db),receipt.statement,clearAssertions(db)]);
 return concurrent??receipt.data;
}
