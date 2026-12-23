'use client'
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api, ApiError, type AdPlatform } from '@/lib/api'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import { TextField } from '@/components/shared/text-field'
import { Field } from '@/components/shared/form-controls'
import { focusField } from './focus-field'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import Notice from '@/components/shared/notice'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { OverlayDepthContext } from '@/components/shared/overlay-utils'

// 同じSetを使う窓へ開始・完了を通知する。店の切替ではロックを消さない。
const writeStores = new WeakMap<Set<string>, ReturnType<typeof createWriteStore>>()
function createWriteStore(pending: Set<string>) {
 let version = 0
 const listeners = new Set<() => void>()
 const notify = () => { version += 1; listeners.forEach(listener => listener()) }
 return {
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  snapshot: () => version,
  add: (key: string) => { pending.add(key); notify() },
  delete: (key: string) => { pending.delete(key); notify() },
 }
}
export function useAdWriteLock(pending: Set<string>) {
 let store = writeStores.get(pending)
 if (!store) { store = createWriteStore(pending); writeStores.set(pending, store) }
 useSyncExternalStore(store.subscribe, store.snapshot, () => 0)
 return store
}

type ConfigField = {key: string; label: string; secret?: boolean}
export const AD_CONNECTION_FIELDS: Record<string, ConfigField[]> = {
 meta:[{key:'ad_account_id',label:'広告アカウントID'},{key:'pixel_id',label:'ピクセルID'},{key:'access_token',label:'アクセストークン',secret:true}],
 google:[{key:'customer_id',label:'広告アカウントID'},{key:'conversion_action_id',label:'コンバージョンアクションID'},{key:'oauth_token',label:'アクセストークン',secret:true},{key:'developer_token',label:'開発者トークン',secret:true}],
 tiktok:[{key:'advertiser_id',label:'広告アカウントID'},{key:'pixel_code',label:'ピクセルコード'},{key:'access_token',label:'アクセストークン',secret:true}],
 x:[{key:'account_id',label:'広告アカウントID'},{key:'conversion_id',label:'コンバージョンID'},{key:'api_key',label:'APIキー',secret:true},{key:'api_secret',label:'APIシークレット',secret:true},{key:'x_oauth_token',label:'アクセストークン',secret:true},{key:'x_oauth_token_secret',label:'トークンシークレット',secret:true}],
}
export default function AdConnectionDialog({provider,platform,accountId,onClose,onSaved,pendingWrites}:{provider:{key:string;label:string};platform?:AdPlatform;accountId:string;onClose:()=>void;onSaved:()=>Promise<void>;pendingWrites?:Set<string>}) {
  const saveErrors = useSaveFormErrors()
 const [values,setValues]=useState<Record<string,string>>(()=>Object.fromEntries(AD_CONNECTION_FIELDS[provider.key].map(f=>[f.key,f.secret?'':String(platform?.config[f.key]??'')]))), [requestBusy,setBusy]=useState(false),[error,setError]=useState('')
 const localPending=useRef(new Set<string>())
 const pending=pendingWrites??localPending.current
 const writes=useAdWriteLock(pending)
 const lock=JSON.stringify(['connect',accountId,provider.key])
 const busy=requestBusy||pending.has(lock)
 const context=useRef({accountId,provider:provider.key})
 if(context.current.accountId!==accountId||context.current.provider!==provider.key)context.current={accountId,provider:provider.key}
 const persisted=useRef(platform)
 const baseline=useRef(values)
 useEffect(()=>{
  const initial=Object.fromEntries(AD_CONNECTION_FIELDS[provider.key].map(f=>[f.key,f.secret?'':String(platform?.config[f.key]??'')]))
  setBusy(false);setError('');setFieldErrors({});setValues(initial)
  persisted.current=platform;baseline.current=initial
  // 同じ対象の再読込では編集中の値を消さず、店・媒体を変えた時だけ初期化する。
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[accountId,provider.key])
 const depth=useContext(OverlayDepthContext)
 const guard=useUnsavedGuard({dirty:busy||Object.keys(values).some(key=>values[key]!==baseline.current[key]),busy,onDiscard:onClose})
 const [fieldErrors,setFieldErrors]=useState<Record<string,string>>({})
 const current=useRef(true)
 // 付くたびに true へ戻す（開発時の StrictMode の付ける→外す→付けるで false が残らないように）。
 useEffect(()=>{current.current=true;return()=>{current.current=false}},[])
 async function connect() {
  if(busy)return
  const fields=AD_CONNECTION_FIELDS[provider.key]
  const existing=persisted.current
  setError('')
  const missing=fields.filter(f=>!values[f.key]?.trim() && !(f.secret && existing?.secretKeys?.includes(f.key)))
  setFieldErrors(Object.fromEntries(missing.map(f=>[f.key,`${f.label}を入力してください`])))
  if(missing.length){focusField(`ad-connect-${missing[0].key}`);return}
  if(pending.has(lock))return
  writes.add(lock)
  const started=context.current
  const isCurrent=()=>current.current&&context.current===started
  setBusy(true);setError('')
  try {
   const config={...existing?.config,...Object.fromEntries(fields.filter(f=>values[f.key]?.trim()).map(f=>[f.key,values[f.key].trim()]))}
   const saved=existing ? await api.adPlatforms.update(existing.id,{config,isActive:false}) : await api.adPlatforms.create({name:provider.key,displayName:provider.label,lineAccountId:accountId,config})
   if(!isCurrent())return
   if(!saved.success)throw new Error('save')
   persisted.current=saved.data
   baseline.current={...values}
   const result=await api.adPlatforms.connect(saved.data.id)
   if(!isCurrent())return
   if(!result.success){setError('接続を確認できませんでした。入力した項目と広告側の権限を確認してください');return}
   await onSaved()
   if(!isCurrent())return
   guard.disarm()
   onClose()
  } catch (saveFailure) {
    if(!isCurrent())return
    if(!existing && saveFailure instanceof ApiError && saveFailure.status===409){
     setError('すでに作成されています。接続状況を読み直しています。')
     try {
      const response=await api.adPlatforms.list(accountId)
      if(!isCurrent())return
      if(!response.success)throw new Error('reload')
      const found=response.data.find(item=>item.name===provider.key)
      if(!found)throw new Error('missing')
      persisted.current=found
      await onSaved()
      if(isCurrent())setError('すでに作成されています。接続状況を読み直しました。内容を確認して、もう一度接続してください。')
     } catch {
      if(isCurrent())setError('すでに作成されています。接続状況を読み直せませんでした。閉じてから一覧を読み直してください。')
     }
     return
    }
    const fieldFailure = saveErrors.capture(saveFailure);
if(current.current){ if (!fieldFailure)setError('接続できませんでした。入力と広告側の権限を確認して、もう一度お試しください') }}
  finally {writes.delete(lock);if(isCurrent())setBusy(false)}
 }
 return <SaveErrorScope errors={saveErrors}> <Dialog key={`${accountId}:${provider.key}`} contentLayout="form" open busy={busy} title={`${provider.label}をつなぐ`} onCancel={()=>{if(!busy)onClose()}} footer={<DialogActions><Button disabled={busy} onClick={onClose}>閉じる</Button><Button variant="primary" disabled={busy} onClick={()=>connect()} busy={Boolean(busy)} busyLabel="確認しています…">接続を確認してつなぐ</Button></DialogActions>}>
  <p className="mb-4 text-sm">広告側の費用を読み取って接続を確認します。鍵の値は再表示しません。</p>
  <div className="space-y-3">{AD_CONNECTION_FIELDS[provider.key].map(field=><Field key={field.key} label={field.label} htmlFor={`ad-connect-${field.key}`} error={fieldErrors[field.key]}><SaveErrorField names={["values"]}><TextField aria-label={field.label} type={field.secret?'password':'text'} value={values[field.key]??''} autoComplete={field.secret?'new-password':undefined} placeholder={field.secret&&platform?.secretKeys?.includes(field.key)?'保存済み（空欄なら保持）':''} onChange={e=>{setValues(v=>({...v,[field.key]:e.target.value}));setFieldErrors(v=>({...v,[field.key]:''}))}}/></SaveErrorField></Field>)}</div>
  {error&&<Notice tone="danger" className="mt-3" >{error}</Notice>}
 </Dialog><OverlayDepthContext.Provider value={depth+2}><UnsavedLeaveDialog open={guard.leaveTarget !== null} busy={busy} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave}/></OverlayDepthContext.Provider></SaveErrorScope>
}
