'use client'
import { useEffect,useRef,useState } from 'react'
import { useRouter } from 'next/navigation'
import Button from '@/components/shared/button'
import Dialog,{ DialogActions } from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import { SaveErrorScope,useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { api } from '@/lib/api'
import { describeSaveFailure } from '@/lib/api/transport/errors'
import { clearFeatureSettingsCache,loadFeatureSettings } from '@/lib/feature-settings-cache'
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
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),lock=useRef(false),alive=useRef(true),permission=useRef(canManage),saveErrors=useSaveFormErrors()
 permission.current=canManage
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
 const name=FOLLOWUP_FEATURE_NAMES[request.feature]
 async function turnOn(){
  if(lock.current||!permission.current)return
  lock.current=true;setBusy(true);setError('');saveErrors.reset()
  try{
   // ほかの人の変更を消さないよう、直前の版を読み、この機能だけを変える。
   clearFeatureSettingsCache(accountId)
   const current=await loadFeatureSettings(accountId)
   if(!current.success)throw new Error(current.error||'機能の設定を読み込めませんでした')
   if(!alive.current||!permission.current)return
   if(current.data.features[request.feature]!==true){
    const saved=await api.featureSettings.save(accountId,{features:{[request.feature]:true},expectedVersion:current.data.version,reason:`LINE来店フォローの画面から${name}をオンにしました`})
    if(!saved.success)throw new Error(saved.error||'機能の設定を保存できませんでした')
   }
   window.dispatchEvent(new CustomEvent<FeatureSettingsUpdate>(FEATURE_SETTINGS_UPDATED_EVENT,{detail:{accountId}}))
   if(!alive.current)return
   notifyToast(`${name}をオンにしました`)
   onCancel()
   if(request.href)onOpen(request.href)
  }catch(e){if(alive.current&&!saveErrors.capture(e))setError(describeSaveFailure(e))}
  finally{lock.current=false;if(alive.current)setBusy(false)}
 }
 return <SaveErrorScope errors={saveErrors}><Dialog open size="small" title={`${name}がオフになっています`} busy={busy} onCancel={onCancel}
  description={request.href?'オンにすると、ここで作った内容を詳しく直せます（左のメニューにも出ます）。':`来店フォローの一部は${name}を使って送ります。オンにするまで、この送り方では送られません。${request.feature==='automations'?'予約確定と空きの案内は、代わりに決まった案内を送ります。':''}（左のメニューにも出ます）。`}
  footer={<DialogActions><Button variant="secondary" disabled={busy} onClick={onCancel}>やめる</Button><Button variant="primary" busy={busy} widthReserve="idle" disabled={!canManage} lockedReason={lockedReason} onClick={()=>void turnOn()}>{request.href?'オンにして開く':'オンにする'}</Button></DialogActions>}>
  {error&&<Notice tone="danger" role="alert">{error}</Notice>}
 </Dialog></SaveErrorScope>
}

/** 窓の中と一覧で同じ開き方をする。未保存の確かめは呼び出し元の guarded を通す。 */
export function useFollowupFeatureGate({accountId,canManage,lockedReason}:{accountId:string;canManage:boolean;lockedReason?:string}){
 const features=useFollowupFeatures(accountId),router=useRouter(),[request,setRequest]=useState<FollowupFeatureRequest|null>(null)
 return {...features,ask:setRequest,dialog:(guarded:(action:()=>void)=>void)=>request&&<FollowupFeatureDialog accountId={accountId} request={request} canManage={canManage} lockedReason={lockedReason} onCancel={()=>setRequest(null)} onOpen={href=>guarded(()=>router.push(href))}/>}
}
