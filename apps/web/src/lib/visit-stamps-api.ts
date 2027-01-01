import { fetchApi, fetchApiBlob } from './api';
import type { VisitStampCard,VisitStampCardInput,VisitStampWallet,VisitStampEntry } from '@line-crm/shared';
type Response<T>={success:true;data:T};
export interface VisitStampNotificationSettings {
 version:number;
 enabled:boolean;
 enabledAt:string|null;
 consumesMessages:number;
 preview:{normal:string;reward:string};
}
const path=(s:string)=>`/api/visit-stamps${s}`;
const send=<T>(s:string,method:string,body:unknown)=>fetchApi<Response<T>>(path(s),{method,body:JSON.stringify(body)});
/** 案A（紙のカードと同じ決まり）を読み書きできる画面だと伝える印。付けない呼び出しは案Aの権利を残高の決まりとして扱わない。 */
export const VISIT_STAMP_CONTRACT={'X-Visit-Stamp-Contract':'milestone-v1'} as const;
const milestoneSend=<T>(s:string,method:string,body:unknown)=>fetchApi<Response<T>>(path(s),{method,body:JSON.stringify(body),headers:VISIT_STAMP_CONTRACT});
const milestoneGet=<T>(s:string)=>fetchApi<Response<T>>(path(s),{headers:VISIT_STAMP_CONTRACT});
const card=(id:string)=>`/cards/${encodeURIComponent(id)}`;
export const visitStampsApi={
 notificationSettings:(accountId:string)=>fetchApi<Response<VisitStampNotificationSettings>>(path(`/notification-settings?${new URLSearchParams({accountId})}`)),
 saveNotificationSettings:(accountId:string,enabled:boolean,expectedVersion:number)=>send<VisitStampNotificationSettings>('/notification-settings','PUT',{accountId,enabled,expectedVersion}),
 storefrontQr:(id:string,accountId:string)=>fetchApi<Response<import('@line-crm/shared').VisitStampQr|null>>(path(`/cards/${encodeURIComponent(id)}/storefront-qr?${new URLSearchParams({accountId})}`)),
 issueStorefrontQr:(id:string,accountId:string,input:import('@line-crm/shared').VisitStampQrInput)=>send<import('@line-crm/shared').VisitStampQr>(`/cards/${encodeURIComponent(id)}/storefront-qr`,'POST',{...input,accountId}),
 issueStaffQr:(id:string,accountId:string,input:import('@line-crm/shared').VisitStampQrInput)=>send<import('@line-crm/shared').VisitStampQr>(`/cards/${encodeURIComponent(id)}/staff-qr`,'POST',{...input,accountId}),
 staffQrStatus:(id:string,accountId:string)=>fetchApi<Response<import('@line-crm/shared').VisitStampQrStatus>>(path(`/staff-qr/${encodeURIComponent(id)}?${new URLSearchParams({accountId})}`)),
 revokeStaffQr:(id:string,accountId:string)=>fetchApi<Response<{id:string}>>(path(`/staff-qr/${encodeURIComponent(id)}?${new URLSearchParams({accountId})}`),{method:'DELETE'}),

 entries:(query:import('@line-crm/shared').VisitStampEntryQuery)=>milestoneGet<import('@line-crm/shared').VisitStampEntryPage>(`/entries?${new URLSearchParams(Object.entries(query).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)]))}`),
 paperPhoto:(accountId:string,id:string)=>fetchApiBlob(path(`/paper-photos/${encodeURIComponent(id)}?${new URLSearchParams({accountId})}`)),
 cards:(accountId?:string)=>fetchApi<Response<VisitStampCard[]>&{milestoneEnabled?:boolean}>(path(`/cards${accountId?`?${new URLSearchParams({accountId})}`:''}`),{headers:VISIT_STAMP_CONTRACT}),
 /** この店が使う共通カード。使っていなければ null。 */
 groupCard:(accountId:string)=>fetchApi<Response<import('@line-crm/shared').VisitStampStoreGroupCard|null>>(path(`/group-card?${new URLSearchParams({accountId})}`)),
 saveStoreRules:(accountId:string,rules:import('@line-crm/shared').VisitStampStoreRules,expectedVersion:number)=>send<import('@line-crm/shared').VisitStampGroupStore>('/group-card','PUT',{accountId,rules,expectedVersion}),
 /** 同じ requestId のカードが既にあれば、作らずに今の内容と alreadyCreated（sameInput＝送った入力と同じか）を返す。next があれば次の種類も一緒に作る。 */
 create:(body:VisitStampCardInput&{next?:VisitStampCardInput})=>fetchApi<Response<VisitStampCard>&{alreadyCreated?:boolean;sameInput?:boolean}>(path('/cards'),{method:'POST',body:JSON.stringify(body),headers:VISIT_STAMP_CONTRACT}),
 /** 次の種類のカードを作り、元カードの次のカードにする（元カードの版が合う時だけ両方を書く）。 */
 nextTier:(id:string,body:{card:VisitStampCardInput;next:VisitStampCardInput;requestId?:string})=>milestoneSend<{card:VisitStampCard;nextCard:VisitStampCard}>(`/cards/${encodeURIComponent(id)}/next-tier`,'POST',body),
 save:(id:string,body:VisitStampCardInput)=>milestoneSend<VisitStampCard>(`/cards/${encodeURIComponent(id)}`,'PUT',body),
 wallet:(id:string,accountId:string,friendId:string)=>milestoneGet<{wallet:VisitStampWallet;entries:VisitStampEntry[]}>(`/cards/${encodeURIComponent(id)}/wallet?${new URLSearchParams({accountId,friendId})}`),
 grant:(id:string,body:{accountId:string;friendId:string;count:number;reason:string;requestId:string;source?:'manual'|'paper'})=>milestoneSend<VisitStampWallet>(`/cards/${encodeURIComponent(id)}/grants`,'POST',body),
 reverse:(id:string,reason:string)=>send<VisitStampWallet>(`/entries/${encodeURIComponent(id)}/reverse`,'POST',{reason}),
 current:(id:string,accountId:string,friendId:string)=>fetchApi<Response<import('@line-crm/shared').VisitStampCurrentTier>>(path(`/cards/${encodeURIComponent(id)}/current?${new URLSearchParams({accountId,friendId})}`)),
 revoke:(id:string,friendId:string,accountId:string,requestId:string)=>send<import('@line-crm/shared').VisitStampRevokeResult>(`/cards/${encodeURIComponent(id)}/wallets/${encodeURIComponent(friendId)}/revoke`,'POST',{accountId,requestId}),
 pins:(accountId:string)=>fetchApi<Response<import('@line-crm/shared').VisitStampPinStatus[]>>(path(`/pins?${new URLSearchParams({accountId})}`)),
 setPin:(staffId:string,accountId:string,pin:string)=>send<{staffId:string;accountId:string;configured:true}>(`/pins/${encodeURIComponent(staffId)}`,'PUT',{accountId,pin}),
 paperRequests:(accountId:string)=>fetchApi<Response<Array<{id:string;photo_url:string;stamps:number;status:string}>>>(path(`/paper-requests?${new URLSearchParams({accountId})}`)),
 reviewPaper:(id:string,action:'approve'|'reject',reason:string)=>send<{id:string;status:string}>(`/paper-requests/${encodeURIComponent(id)}/review`,'POST',{action,reason}),
 checkout:(kind:'restaurant'|'booking',id:string,amount:number)=>send<{visitId:string;amount:number;recorded:true}>(`/visits/${kind}/${encodeURIComponent(id)}/checkout`,'POST',{amount}),
};

/** 案Aの口。前のカードは20枚ずつ、配分は100件ずつ。続きは nextCursor が null になるまで。 */
export const visitStampMilestoneApi={
 /** 共通カードに替えた店で、前の店のカードに残った使える特典。読むだけで数は移さない。 */
 leftovers:(accountId:string,friendId:string)=>milestoneGet<import('@line-crm/shared').VisitStampLeftoverCard[]>(`/leftover-rewards?${new URLSearchParams({accountId,friendId})}`),
 issues:(id:string,accountId:string,friendId:string,cursor?:string|null)=>milestoneGet<import('@line-crm/shared').VisitStampIssuedCardPage>(`${card(id)}/issues?${new URLSearchParams({accountId,friendId,...(cursor?{cursor}:{})})}`),
 wallet:(id:string,accountId:string,friendId:string)=>milestoneGet<{wallet:VisitStampWallet;entries:VisitStampEntry[]}>(`${card(id)}/wallet?${new URLSearchParams({accountId,friendId})}`),
 operation:(id:string,accountId:string,friendId:string,operationId:string)=>milestoneGet<import('@line-crm/shared').VisitStampOperationStatus>(`${card(id)}/operations/${encodeURIComponent(operationId)}?${new URLSearchParams({accountId,friendId})}`),
 resume:(id:string,accountId:string,friendId:string,operationId:string)=>milestoneSend<import('@line-crm/shared').VisitStampOperationStatus>(`${card(id)}/operations/${encodeURIComponent(operationId)}/resume`,'POST',{accountId,friendId}),
 allocations:(id:string,accountId:string,friendId:string,entryId:string,cursor?:string|null)=>milestoneGet<import('@line-crm/shared').VisitStampAllocationPage>(`${card(id)}/entries/${encodeURIComponent(entryId)}/allocations?${new URLSearchParams({accountId,friendId,...(cursor?{cursor}:{})})}`),
 revoke:(id:string,friendId:string,accountId:string,requestId:string,issuedCardId:string)=>milestoneSend<import('@line-crm/shared').VisitStampRevokeResult>(`${card(id)}/wallets/${encodeURIComponent(friendId)}/revoke`,'POST',{accountId,requestId,issuedCardId}),
 transferLegacy:(id:string,body:{accountId:string;friendId:string;refundEntryId:string;count:number;reason:string})=>milestoneSend<VisitStampWallet>(`${card(id)}/legacy-corrections`,'POST',body),
 useLegacy:(id:string,body:{accountId:string;friendId:string;rewardId:string;requestId:string;reason:string;pin:string})=>milestoneSend<{id:string;status:'used';staffId:string;staffName:string;wallet:VisitStampWallet}>(`${card(id)}/legacy-corrections/use`,'POST',body),
};
