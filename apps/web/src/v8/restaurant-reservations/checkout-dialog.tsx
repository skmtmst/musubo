'use client'
import { useEffect, useRef, useState } from 'react'
import { isSaveConflict } from '@/components/shared/save-conflict'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import { AffixedTextField } from '@/components/shared/text-field'
import Notice from '@/components/shared/notice'
import Button from '@/components/shared/button'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { ApiError } from '@/lib/api'

/**
 * 退店の入口を共用し、応答が失われても同じ依頼ID・金額で再送する。
 * 金額の欄は、来店の記録のあとに台帳を読み直している間（canWrite が一時的に false）も打てる。押せないのは［退店にする］だけ。
 */
export function CheckoutDialog({ description, canWrite, onClose, onSave, onReload }: {
 description:string; canWrite:boolean; onClose:()=>void
 onSave:(amount:number|undefined,requestId:string)=>Promise<unknown>; onReload?:()=>void|Promise<unknown>
}) {
 const saveErrors=useSaveFormErrors()
 const [amount,setAmount]=useState('')
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState<unknown>(null)
 const [invalid,setInvalid]=useState('')
 const working=useRef(false)
 const operation=useRef<{amount:number|undefined;id:string}|null>(null)
 const active=useRef(true)
 useEffect(()=>{active.current=true;return()=>{active.current=false}},[])
 const allowed=useRef(canWrite);allowed.current=canWrite
 const conflict=isSaveConflict(error)
 const save=()=>{
  if(!active.current||!allowed.current||working.current||conflict)return
  // 金額は空欄でも退店できる（12/21 Masato 決定 R9）。入れたときだけ整数か確かめる。
  const trimmed=amount.trim()
  if(trimmed&&(!/^\d+$/.test(trimmed)||!Number.isSafeInteger(Number(trimmed))||Number(trimmed)>100000000)){setInvalid('0〜100,000,000円の整数を入れてください。');return}
  const value=trimmed?Number(trimmed):undefined
  if(!operation.current||operation.current.amount!==value)operation.current={amount:value,id:crypto.randomUUID()}
  working.current=true;setBusy(true);setError(null);setInvalid('');saveErrors.reset()
  return (async()=>{
   try {
    const result=await onSave(value,operation.current!.id)
    if(result&&typeof result==='object'&&'error' in result)throw result.error
    if(result&&typeof result==='object'&&'savedButUnread' in result&&result.savedButUnread){setError(new ApiError(409,'保存しました。最新の予約を読み直してください。'));return}
    if(active.current)onClose()
   }catch(caught){if(!saveErrors.capture(caught))setError(caught)}finally{working.current=false;setBusy(false)}
  })()
 }
 return <SaveErrorScope errors={saveErrors}><Dialog open contentLayout="form" title="退店にしますか？" description={description} designWidth={480} busy={busy} confirmLabel="退店にする" confirmDisabled={!canWrite||conflict} onCancel={()=>{if(!working.current)onClose()}} onConfirm={()=>save()}>
  <Field label="お会計の金額（税込）" error={invalid} note="分析と来店スタンプに使います。">
   <SaveErrorField names={['checkoutAmount','checkout_amount']}><AffixedTextField layout="field" startAdornment="¥" inputMode="numeric" value={amount} disabled={busy||conflict} onChange={event=>{setAmount(event.target.value);setInvalid('')}} placeholder="例：8600" /></SaveErrorField>
  </Field>
  {error?<Notice tone="danger" role="alert" message={describeApiFailure(error,'退店の記録')} action={onReload?<Button size="compact" busyLabel="読み込んでいます…" widthReserve="idle" onClick={onReload}>読み直す</Button>:undefined}/>:null}
 </Dialog></SaveErrorScope>
}
