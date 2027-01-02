'use client'
import { requiredRestaurantFollowupParts, type BroadcastBubble, type RestaurantFollowupTrigger } from '@line-crm/shared'
import LinePreview, { LinePreviewFlex, LinePreviewMessage } from '@/components/shared/line-preview'
import { BubblePreview } from '@/components/broadcasts/broadcast-preview-model'
/** 店名だけは見本の値を使わず、この店の登録を見せる。 */
function withStoreName(bubble:BroadcastBubble,storeName:string):BroadcastBubble{
 if(bubble.type!=='flex'||typeof bubble.content.flexJson!=='string')return bubble
 return {...bubble,content:{...bubble.content,flexJson:bubble.content.flexJson.replaceAll('{{var.store_name}}',JSON.stringify(storeName).slice(1,-1))}}
}
export function FollowupMessageSample({bubbles,storeName,trigger,compact=false,overview=false,deviceLabel}:{
 bubbles:BroadcastBubble[];storeName:string;trigger?:RestaurantFollowupTrigger;compact?:boolean;overview?:boolean;deviceLabel?:string
}){
 const preview = bubbles.map(bubble=><BubblePreview key={bubble.id} bubble={withStoreName(bubble,storeName)} accountName={storeName} composer/>)
 if (trigger) for (const part of requiredRestaurantFollowupParts(trigger, JSON.stringify(bubbles))) {
  preview.push(part.messageType === 'flex'
   ? <LinePreviewFlex key={part.id} maxWidth={210} content={part.messageContent} />
   : <LinePreviewMessage key={part.id} accountName={storeName} avatar={storeName.slice(0, 1)} time="">{part.messageContent}</LinePreviewMessage>)
 }
 if (overview) return <>{preview.slice(0, 1)}</>
 return <LinePreview deviceLabel={deviceLabel} title={null} accountName={storeName} scaleToFit={compact} compact={compact}>{preview}</LinePreview>
}
