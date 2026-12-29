import {getVersionedAccountSetting,saveVersionedAccountSetting} from '@line-crm/db';
import {StampError} from './visit-stamp-rules.js';
export const STAMP_NOTIFY_KEY='visit_stamp.award_notification_v1';
export interface StampNotifyData {enabled:boolean;enabledAt:string|null}
export function stampAwardText(name:string,count:number,balance:number,remaining:number|null,rewardNames:string[]=[]){
 return rewardNames.length?`「${name}」にスタンプが${count}個たまりました。「${rewardNames.join('・')}」の特典に届きました。`:
 `「${name}」にスタンプが${count}個たまりました。現在${balance}個です。${remaining===null?'':`次の特典まであと${remaining}個です。`}`;
}
export async function stampNotifySettings(db:D1Database,accountId:string){
 const saved=await getVersionedAccountSetting<StampNotifyData>(db,accountId,STAMP_NOTIFY_KEY);
 return {version:saved?.version??0,enabled:saved?.data.enabled===true,enabledAt:saved?.data.enabledAt??null,
  consumesMessages:1,preview:{normal:stampAwardText('来店カード',1,3,7),reward:stampAwardText('来店カード',1,10,0,['ゴール特典'])}};
}
export async function saveStampNotifySettings(db:D1Database,accountId:string,input:Record<string,unknown>){
 if(typeof input.enabled!=='boolean'||!Number.isSafeInteger(input.expectedVersion)||Number(input.expectedVersion)<0)throw new StampError('通知設定と版を確認してください');
 const current=await stampNotifySettings(db,accountId);
 const result=await saveVersionedAccountSetting(db,{accountId,key:STAMP_NOTIFY_KEY,expectedVersion:Number(input.expectedVersion),data:{enabled:input.enabled,enabledAt:input.enabled?(current.enabled?current.enabledAt:new Date().toISOString()):null}});
 if(result.status==='conflict')throw new StampError('ほかの人が先に設定を保存しました。読み直してください',409);
 return stampNotifySettings(db,accountId);
}
