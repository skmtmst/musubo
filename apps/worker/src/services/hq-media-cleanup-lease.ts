import {HqMediaError} from './hq-media-errors.js';

/** 待ち時間中もリースを更新し、失った実行は次の不可逆操作へ進めない。 */
export function cleanupLease(db:D1Database,id:string,token:string,started:Date){
  const wall=Date.now();let renewed=wall,stopped=false,lost=false,inFlight=Promise.resolve();
  const time=()=>new Date(started.getTime()+Date.now()-wall);
  const refresh=async(force=false)=>{
    if(stopped || lost)throw new HqMediaError('CLEANUP_LEASE_LOST',409,'削除処理の担当が変わったため保留しました');
    if(!force && Date.now()-renewed<30_000)return;
    renewed=Date.now();
    const row=await db.prepare(`UPDATE hq_media_cleanup_jobs SET lease_expires_at=?
      WHERE id=? AND lease_token=? AND state IN('scanning','deleting') RETURNING id`)
      .bind(new Date(time().getTime()+300_000).toISOString(),id,token).first();
    if(!row){lost=true;throw new HqMediaError('CLEANUP_LEASE_LOST',409,'削除処理の担当が変わったため保留しました');}
  };
  const timer=setInterval(()=>{inFlight=inFlight.then(()=>refresh(true)).catch(()=>{lost=true;});},30_000);
  return {time,refresh,async stop(){stopped=true;clearInterval(timer);await inFlight;}};
}
