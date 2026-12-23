'use client'
import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { api,type BroadcastBubble } from '@/lib/api'
import { lineSenderApi } from '@/lib/api/helpers/gap1'
import { messageTemplateToBubble,type BroadcastTemplateOption } from '@/lib/broadcast-template'
import type { Dispatch,RefObject,SetStateAction } from 'react'
type ApplyBroadcastTemplateContext={
 onApplied?:(senderId:string)=>void
 placeTemplateBubble:(bubble:BroadcastBubble)=>boolean|void
 saveErrors:ReturnType<typeof useSaveFormErrors>
 selectedAccountId:string|null
 selectedAccountIdRef:RefObject<string|null>
 setComposerBusy:Dispatch<SetStateAction<boolean>>
 setShowTemplatePicker:Dispatch<SetStateAction<boolean>>
 setTemplateApplyError:Dispatch<SetStateAction<string>>
 templateApplyLock:RefObject<boolean>
}
export async function applyBroadcastTemplate(ctx:ApplyBroadcastTemplateContext,template:BroadcastTemplateOption){
 const accountId=ctx.selectedAccountId
 if(ctx.templateApplyLock.current)return
 ctx.templateApplyLock.current=true;ctx.setComposerBusy(true);ctx.setTemplateApplyError('')
 try{
  let source=template
  if(template.accountId&&template.accountId!==accountId){ctx.setTemplateApplyError('このアカウントで使えるテンプレートを選んでください。');return}
  if(template.messageType==='carousel'){
   const detail=await api.templates.get(template.id)
   if(ctx.selectedAccountIdRef.current!==accountId)return
   if(!detail.success||(detail.data.accountId&&detail.data.accountId!==accountId)){ctx.setTemplateApplyError('このアカウントで使えるテンプレートを読み込めませんでした。');return}
   source={...template,carouselActions:detail.data.carouselActions,carouselTapLimitMode:detail.data.carouselTapLimitMode,carouselTapLimitText:detail.data.carouselTapLimitText}
  }
  if(source.senderId&&!accountId){ctx.setTemplateApplyError('送り手を使うアカウントを選んでください。');return}
  if(source.senderId&&accountId){
   const senders=await lineSenderApi.list(accountId)
   if(ctx.selectedAccountIdRef.current!==accountId)return
   if(!senders.success||!senders.data.some(row=>row.id===source.senderId&&row.status==='active'&&!row.iconMissing)){
    ctx.setTemplateApplyError('このテンプレートの送り手は現在使えません。テンプレートで送り手を選び直してください。');return
   }
  }
  const bubble=messageTemplateToBubble(source)
  if(!bubble){ctx.setTemplateApplyError('このテンプレートの内容を読み込めませんでした');return}
  if(ctx.placeTemplateBubble(bubble)===false)return
  ctx.onApplied?.(source.senderId??'');ctx.setShowTemplatePicker(false)
 }catch(error){const fieldFailure=ctx.saveErrors.capture(error);if(ctx.selectedAccountIdRef.current===accountId&&!fieldFailure)ctx.setTemplateApplyError('テンプレートを読み込めませんでした。もう一度選んでください。')}
 finally{ctx.templateApplyLock.current=false;if(ctx.selectedAccountIdRef.current===accountId)ctx.setComposerBusy(false)}
}
