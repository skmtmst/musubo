'use client'
import { useEffect,useState } from 'react'
import { useRouter } from 'next/navigation'
import { FeatureTurnOnDialog } from '@/components/feature-turn-on-dialog'
import Button from '@/components/shared/button'
import { FEATURE_SETTINGS_UPDATED_EVENT,type FeatureSettingsUpdate } from '@/lib/feature-settings-event'
import { loadFeatureVisibility } from '@/lib/feature-visibility-cache'

/** この画面から開く先・送る時に使う機能の名前。左のメニューと同じ言葉にする。 */
export const FOLLOWUP_FEATURE_NAMES={automations:'オートメーション',reminders:'リマインダ',scenarios:'シナリオ配信',templates:'テンプレート',broadcasts:'一斉配信'} as const
export type FollowupFeature=keyof typeof FOLLOWUP_FEATURE_NAMES
export const followupPathFeature=(path:string):FollowupFeature|null=>{
 const key=path.split(/[/?]/)[1]
 return key&&Object.hasOwn(FOLLOWUP_FEATURE_NAMES,key)?key as FollowupFeature:null
}

/** 機能のオン・オフ。読めない間はオフと言い切らず、行き先の確かめに任せる。 */
export function useFollowupFeatures(accountId:string){
 const [loaded,setLoaded]=useState<{accountId:string;features:Record<string,boolean>}|null>(null),[revision,setRevision]=useState(0)
 useEffect(()=>{
  const updated=(event:Event)=>{if((event as CustomEvent<FeatureSettingsUpdate>).detail?.accountId===accountId)setRevision(value=>value+1)}
  window.addEventListener(FEATURE_SETTINGS_UPDATED_EVENT,updated)
  return()=>window.removeEventListener(FEATURE_SETTINGS_UPDATED_EVENT,updated)
 },[accountId])
 useEffect(()=>{
  let live=true
  void loadFeatureVisibility(accountId).then(result=>{const features=result.success?result.data?.features:null;if(live&&features)setLoaded({accountId,features})}).catch(()=>{})
  return()=>{live=false}
 },[accountId,revision])
 const features=loaded?.accountId===accountId?loaded.features:null
 return {isOff:(key:FollowupFeature)=>features?.[key]===false,isOn:(key:FollowupFeature)=>features?.[key]===true}
}

export interface FollowupFeatureRequest {feature:FollowupFeature;href:string|null}

/** 行き先の機能がオフなら移らず、この場でオンにするか聞く。 */
export function FollowupFeatureLink({href,off,onBlocked,children}:{href:string;off:(key:FollowupFeature)=>boolean;onBlocked:(request:FollowupFeatureRequest)=>void;children:string}){
 const feature=followupPathFeature(href)
 if(feature&&off(feature))return <Button variant="text" size="inline" textTone="accent" onClick={()=>onBlocked({feature,href})}>{children}</Button>
 return <Button variant="text" size="inline" textTone="accent" href={href}>{children}</Button>
}

export function FollowupFeatureDialog({accountId,request,canManage,lockedReason,onCancel,onOpen}:{accountId:string;request:FollowupFeatureRequest;canManage:boolean;lockedReason?:string;onCancel:()=>void;onOpen:(href:string)=>void}){
 const name=FOLLOWUP_FEATURE_NAMES[request.feature]
 return <FeatureTurnOnDialog accountId={accountId} feature={request.feature} name={name} canManage={canManage} lockedReason={lockedReason} onCancel={onCancel}
  description={`${request.href?'オンにすると、ここで作った内容を詳しく直せます（左のメニューにも出ます）。':`来店フォローの一部は${name}を使って送ります。オンにするまで、この送り方では送られません。${request.feature==='automations'?'予約確定と空きの案内は、代わりに決まった案内を送ります。':''}（左のメニューにも出ます）。`}${request.feature==='automations'?'オフの間の分は送られません。':''}`}
  confirmLabel={request.href?'オンにして開く':'オンにする'} reason={`LINE来店フォローの画面から${name}をオンにしました`}
  onTurnedOn={()=>{onCancel();if(request.href)onOpen(request.href)}}/>
}

/** 窓の中と一覧で同じ開き方をする。未保存の確かめは呼び出し元の guarded を通す。 */
export function useFollowupFeatureGate({accountId,canManage,lockedReason}:{accountId:string;canManage:boolean;lockedReason?:string}){
 const features=useFollowupFeatures(accountId),router=useRouter(),[request,setRequest]=useState<FollowupFeatureRequest|null>(null)
 return {...features,ask:setRequest,dialog:(guarded:(action:()=>void)=>void)=>request&&<FollowupFeatureDialog accountId={accountId} request={request} canManage={canManage} lockedReason={lockedReason} onCancel={()=>setRequest(null)} onOpen={href=>guarded(()=>router.push(href))}/>}
}
