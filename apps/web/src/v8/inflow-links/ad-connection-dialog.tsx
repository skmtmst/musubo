'use client'
import { useContext, useEffect, useRef, useState } from 'react'
import { api, type AdPlatform } from '@/lib/api'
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

type ConfigField = {key: string; label: string; secret?: boolean}
export const AD_CONNECTION_FIELDS: Record<string, ConfigField[]> = {
 meta:[{key:'ad_account_id',label:'広告アカウントID'},{key:'pixel_id',label:'ピクセルID'},{key:'access_token',label:'アクセストークン',secret:true}],
 google:[{key:'customer_id',label:'広告アカウントID'},{key:'conversion_action_id',label:'コンバージョンアクションID'},{key:'oauth_token',label:'アクセストークン',secret:true},{key:'developer_token',label:'開発者トークン',secret:true}],
 tiktok:[{key:'advertiser_id',label:'広告アカウントID'},{key:'pixel_code',label:'ピクセルコード'},{key:'access_token',label:'アクセストークン',secret:true}],
 x:[{key:'account_id',label:'広告アカウントID'},{key:'conversion_id',label:'コンバージョンID'},{key:'api_key',label:'APIキー',secret:true},{key:'api_secret',label:'APIシークレット',secret:true},{key:'x_oauth_token',label:'アクセストークン',secret:true},{key:'x_oauth_token_secret',label:'トークンシークレット',secret:true}],
}
export default function AdConnectionDialog({provider,platform,accountId,onClose,onSaved,pendingWrites}:{provider:{key:string;label:string};platform?:AdPlatform;accountId:string;onClose:()=>void;onSaved:()=>Promise<void>;pendingWrites?:Set<string>}) {
  const saveErrors = useSaveFormErrors()
 const [values,setValues]=useState<Record<string,string>>(()=>Object.fromEntries(AD_CONNECTION_FIELDS[provider.key].map(f=>[f.key,f.secret?'':String(platform?.config[f.key]??'')]))), [busy,setBusy]=useState(false),[error,setError]=useState('')
 const localPending=useRef(new Set<string>())
 const pending=pendingWrites??localPending.current
 const context=useRef({accountId,provider:provider.key})
 if(context.current.accountId!==accountId||context.current.provider!==provider.key)context.current={accountId,provider:provider.key}
 const persisted=useRef(platform)
 const baseline=useRef(values)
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
  const lock=JSON.stringify(['connect',accountId,provider.key])
  if(pending.has(lock))return
  pending.add(lock)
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
    const fieldFailure = saveErrors.capture(saveFailure);
if(current.current){ if (!fieldFailure)setError('接続できませんでした。入力と広告側の権限を確認して、もう一度お試しください') }}
  finally {pending.delete(lock);if(isCurrent())setBusy(false)}
 }
 return <SaveErrorScope errors={saveErrors}> <Dialog contentLayout="form" open busy={busy} title={`${provider.label}をつなぐ`} onCancel={()=>{if(!busy)onClose()}} footer={<DialogActions><Button disabled={busy} onClick={onClose}>閉じる</Button><Button variant="primary" disabled={busy} onClick={()=>connect()} busy={Boolean(busy)} busyLabel="確認しています…">接続を確認してつなぐ</Button></DialogActions>}>
  <p className="mb-4 text-sm">広告側の費用を読み取って接続を確認します。鍵の値は再表示しません。</p>
  <div className="space-y-3">{AD_CONNECTION_FIELDS[provider.key].map(field=><Field key={field.key} label={field.label} htmlFor={`ad-connect-${field.key}`} error={fieldErrors[field.key]}><SaveErrorField names={["values"]}><TextField aria-label={field.label} type={field.secret?'password':'text'} value={values[field.key]??''} autoComplete={field.secret?'new-password':undefined} placeholder={field.secret&&platform?.secretKeys?.includes(field.key)?'保存済み（空欄なら保持）':''} onChange={e=>{setValues(v=>({...v,[field.key]:e.target.value}));setFieldErrors(v=>({...v,[field.key]:''}))}}/></SaveErrorField></Field>)}</div>
  {error&&<Notice tone="danger" className="mt-3" >{error}</Notice>}
 </Dialog><OverlayDepthContext.Provider value={depth+2}><UnsavedLeaveDialog open={guard.leaveTarget !== null} busy={busy} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave}/></OverlayDepthContext.Provider></SaveErrorScope>
}
