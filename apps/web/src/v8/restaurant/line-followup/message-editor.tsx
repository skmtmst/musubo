'use client'
import { useId,useRef,useState,type Ref } from 'react'
import type { BroadcastBubble } from '@line-crm/shared'
import InterpolationInput, { useMessageInterpolation } from '@/components/shared/interpolation-input'
import InterpolationPicker from '@/components/shared/interpolation-picker'
import type { InsertTextFieldHandle, InsertTextFieldProps } from '@/components/shared/insert-text-field'
import {MessageBody} from '@/components/shared/message-insert-row'
import { Field } from '@/components/shared/form-controls'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import Button from '@/components/shared/button'
import { notifyToast } from '@/components/shared/toast'
import { resolveDefaultToken, type InsertTokenSpec } from '@/components/shared/insert-tokens'
import { FollowupTemplatePicker } from './followup-template-picker'
import styles from './board.module.css'
const MAX_FOLLOWUP_TEXT = 5000
const inserts:InsertTokenSpec[]=[
 {token:'{{name}}',label:'名前',hint:'受け取る方のLINEの名前',icon:'user'},
 {token:'{{reservation_datetime}}',label:'予約の時間',hint:'この予約の日時',icon:'calendar'},
 {token:'{{var.guest_count}}',label:'人数',hint:'この予約の人数',icon:'idcard'},
 {token:'{{var.store_name}}',label:'お店の名前',hint:'予約したお店の名前',icon:'store'},
]
const editorTokens:InsertTokenSpec[]=[...inserts,{token:'{{var.reservation_datetime}}',label:resolveDefaultToken('{{var.reservation_datetime}}')?.label??'予約の日時',hint:'この予約の日時',icon:'calendar'}]
function MessageTextBody({value,onValueChange,guideReady,accountId,interpolation,editorRef,...props}:InsertTextFieldProps&{guideReady?:boolean;accountId:string;interpolation:ReturnType<typeof useMessageInterpolation>;editorRef?:Ref<InsertTextFieldHandle | HTMLTextAreaElement | null>}){
 const body = <MessageBody><InterpolationInput ref={editorRef} controls={null} interpolation={interpolation} {...props} accountId={accountId} surface="restaurant_followup" value={value} onValueChange={onValueChange}/></MessageBody>
 return guideReady === undefined ? body : <div data-guide-anchor="followup.body" data-guide-ready={guideReady || undefined}>{body}</div>
}
function MessageText({value,onChange,index,guideReady,accountId,interpolation,editorRef,onFocus}:{interpolation:ReturnType<typeof useMessageInterpolation>;accountId:string;value:string;onChange:(value:string)=>void;index:number;guideReady?:boolean;editorRef?:Ref<InsertTextFieldHandle | HTMLTextAreaElement | null>;onFocus?:()=>void}){
 const id=useId()
 return <Field htmlFor={id} label={index===0?'本文':`本文${index+1}`} required><SaveErrorField names={[...(index===0?["messageBubbles"]:[]),`messageBubbles.${index}.content.text`]}><MessageTextBody editorRef={editorRef} onFocus={onFocus} interpolation={interpolation} accountId={accountId} id={id} aria-required={true} value={value} onValueChange={onChange} maxLength={MAX_FOLLOWUP_TEXT} extraTokens={editorTokens} editorSize="message" guideReady={guideReady}/></SaveErrorField></Field>
}
export function FollowupMessageEditor({bubbles,onChange,accountId,storeName,guideReady}:{bubbles:BroadcastBubble[];onChange:(bubbles:BroadcastBubble[])=>void;accountId:string;storeName:string;guideReady?:boolean}){
 const interpolation = useMessageInterpolation(accountId, 'restaurant_followup')
 const [picker,setPicker]=useState(false),pickerId=useId()
 const activeIndexRef = useRef(0)
 const fieldRefs = useRef<Map<number, InsertTextFieldHandle | HTMLTextAreaElement | null>>(new Map())
 const firstTextIndex = bubbles.findIndex((b) => b.type === 'text')
 const insertIntoActiveBubble = (token: string) => {
  const targetIndex = bubbles[activeIndexRef.current]?.type === 'text' ? activeIndexRef.current : bubbles.findIndex((b) => b.type === 'text')
  if (targetIndex < 0) return
  const targetBubble = bubbles[targetIndex]!
  const current = String(targetBubble.content.text ?? '')
  const field = fieldRefs.current.get(targetIndex)
  const start = field?.selectionStart ?? current.length
  const end = field?.selectionEnd ?? start
  const next = current.slice(0, start) + token + current.slice(end)
  if (next.length > MAX_FOLLOWUP_TEXT) {
   notifyToast('差し込むと文字数の上限を超えます。本文を短くしてから選んでください。', { tone: 'error' })
   return
  }
  onChange(bubbles.map((item, at) => (at === targetIndex ? { ...item, content: { ...item.content, text: next } } : item)))
  requestAnimationFrame(() => {
   const latestField = fieldRefs.current.get(targetIndex)
   if (latestField !== field) return
   latestField?.focus()
   latestField?.setSelectionRange(start + token.length, start + token.length)
  })
 }
 return <div className={styles.stack}>
  <div className={styles.row}><Button variant="secondary" onClick={()=>onChange([{id:crypto.randomUUID(),type:'text',content:{text:''}}])}>テキスト</Button><SaveErrorField names={bubbles[0]?.type!=='text'?["messageBubbles"]:[]}><Button id={pickerId} aria-label="テンプレートから選択する" variant="secondary" onClick={()=>setPicker(true)}>テンプレートから選択する</Button></SaveErrorField><InterpolationPicker triggerVariant="toolbar" catalog={interpolation.catalog} scopeKey={interpolation.scopeKey} disabled={firstTextIndex < 0} title={firstTextIndex < 0 ? 'テキストのときに差し込めます' : undefined} onInsert={insertIntoActiveBubble} /><Button variant="text" href="/templates">新しく作る →</Button></div>
  {bubbles.map((bubble,index)=><div key={bubble.id} className={styles.stack}>{bubble.type==='text'?<MessageText editorRef={(el)=>{fieldRefs.current.set(index,el)}} onFocus={()=>{activeIndexRef.current=index}} interpolation={interpolation} accountId={accountId} value={String(bubble.content.text??'')} index={index} guideReady={index===0?guideReady:undefined} onChange={text=>onChange(bubbles.map((item,at)=>at===index?{...item,content:{...item.content,text}}:item))}/>:<p className="text-body" data-guide-anchor={index===0&&guideReady!==undefined?'followup.body':undefined} data-guide-ready={index===0&&guideReady||undefined}>テンプレートの内容を使います。右の見え方で確認できます。</p>}{bubbles.length>1&&<Button variant="text" onClick={()=>onChange(bubbles.filter((_,at)=>at!==index))}>この吹き出しを外す</Button>}</div>)}
  {bubbles.length<5&&<Button variant="text" onClick={()=>onChange([...bubbles,{id:crypto.randomUUID(),type:'text',content:{text:''}}])}>テキストを足す</Button>}
  {picker&&<FollowupTemplatePicker accountId={accountId} storeName={storeName} onCancel={()=>setPicker(false)} onPick={next=>{onChange(next);setPicker(false)}}/>}
 </div>
}
