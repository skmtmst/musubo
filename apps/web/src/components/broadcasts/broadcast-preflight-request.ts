import type { BroadcastBubble } from '@/lib/api'
import type { SegmentCondition } from '@/lib/segment-condition'
import type { BroadcastDeliveryLimit } from '@line-crm/shared'
import { broadcastSpreadMinutes } from './broadcast-schedule'

export function broadcastPreflightRequest(input:{
 bubbles:BroadcastBubble[];target:{targetType:'tag'|'segment';targetTagId:string|null;segmentConditions?:SegmentCondition|null};
 accountId:string|null;scheduledAt:string|null;deliveryLimit?:BroadcastDeliveryLimit;spreadMinutes:string;broadcastId?:string;
}){
 const first=input.bubbles[0]
 return {broadcastId:input.broadcastId,targetType:input.target.targetType,targetTagId:input.target.targetTagId,
 segmentConditions:input.target.segmentConditions??null,lineAccountId:input.accountId||null,
 messageContent:first?.type==='text'?String(first.content.text??''):'',scheduledAt:input.scheduledAt,
 messageCount:input.bubbles.length,deliveryLimit:input.deliveryLimit,stealthSpreadMinutes:broadcastSpreadMinutes(input.spreadMinutes)}
}
