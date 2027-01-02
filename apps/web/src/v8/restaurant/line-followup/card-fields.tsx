'use client'
import { useEffect,useMemo,useState } from 'react'
import { buildRestaurantFollowupCard,countInterpolationTemplateCharacters,readRestaurantFollowupCard,restaurantReviewUrlError,RESTAURANT_FOLLOWUP_HEADING_MAX,RESTAURANT_FOLLOWUP_MESSAGE_MAX,RESTAURANT_REVIEW_URL_REQUIRED,type BroadcastBubble,type RestaurantFollowupCard,type RestaurantFollowupTrigger } from '@line-crm/shared'
import { DeliverableAssetSelect,deliverableCoupons,type CandidatesStatus } from '@/components/broadcasts/deliverable-asset-select'
import Button from '@/components/shared/button'
import { Field } from '@/components/shared/form-controls'
import InterpolationInput,{ type useMessageInterpolation } from '@/components/shared/interpolation-input'
import { MessageBody } from '@/components/shared/message-insert-row'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { TextField } from '@/components/shared/text-field'
import { api,type BroadcastMessageAsset } from '@/lib/api'
import type { InsertTokenSpec } from '@/components/shared/insert-tokens'
import styles from './board.module.css'

export const REVIEW_URL_FIELD='followup-review-url'
export const COUPON_FIELD='followup-coupon'
/** この画面で作ったカードだけを欄で直せる。手を加えたカードは null。 */
export function followupCard(trigger:RestaurantFollowupTrigger,bubble:BroadcastBubble):RestaurantFollowupCard|null{
 return bubble.type==='flex'?readRestaurantFollowupCard(trigger,'flex',bubble.content.flexJson):null
}
export const followupCardBubble=(trigger:RestaurantFollowupTrigger,bubble:BroadcastBubble,card:RestaurantFollowupCard):BroadcastBubble=>({...bubble,content:{flexJson:buildRestaurantFollowupCard(trigger,card)}})

export interface FollowupCardSources {
 /** Googleビジネスの接続から1つに決まった口コミのページ。 */
 reviewUrl:string|null
 /** クーポンの候補を読む機能（一斉配信）がオンか。 */
 couponsOff:boolean
}
export function FollowupCardFields({trigger,card,index,accountId,interpolation,tokens,sources,guideReady,onChange}:{
 trigger:RestaurantFollowupTrigger;card:RestaurantFollowupCard;index:number;accountId:string;interpolation:ReturnType<typeof useMessageInterpolation>;tokens:InsertTokenSpec[];sources:FollowupCardSources;guideReady?:boolean;onChange:(card:RestaurantFollowupCard)=>void
}){
 const common={accountId,interpolation,surface:'restaurant_followup' as const,extraTokens:tokens,countCharacters:countInterpolationTemplateCharacters}
 const urlError=trigger==='review_request'&&card.reviewUrl?restaurantReviewUrlError(card.reviewUrl):null
 return <div className={styles.stack}>
  <Field htmlFor={`followup-heading-${index}`} label="見出し" required error={card.heading.trim()?undefined:'見出しを入力してください'}><MessageBody><InterpolationInput {...common} id={`followup-heading-${index}`} aria-label="見出し" aria-required singleLine rows={1} maxLength={RESTAURANT_FOLLOWUP_HEADING_MAX} value={card.heading} onValueChange={heading=>onChange({...card,heading})}/></MessageBody></Field>
  <Field htmlFor={`followup-message-${index}`} label="文章"><SaveErrorField names={[...(index===0?['messageBubbles']:[]),`messageBubbles.${index}.content.flexJson`]}><div data-guide-anchor={guideReady===undefined?undefined:'followup.body'} data-guide-ready={guideReady||undefined}><MessageBody><InterpolationInput {...common} id={`followup-message-${index}`} aria-label="文章" maxLength={RESTAURANT_FOLLOWUP_MESSAGE_MAX} value={card.message} onValueChange={message=>onChange({...card,message})}/></MessageBody></div></SaveErrorField></Field>
  {trigger==='review_request'&&<Field htmlFor={REVIEW_URL_FIELD} label="口コミのページのURL" required error={urlError??undefined} note={card.reviewUrl?undefined:RESTAURANT_REVIEW_URL_REQUIRED} helpLabel="口コミのページのURL" help="「口コミを書く」ボタンで開くページです。Googleなら、ビジネスプロフィールの「クチコミを増やす」で出るリンクを貼ってください。食べログなど、ほかの口コミのページも使えます。">
   <TextField id={REVIEW_URL_FIELD} type="url" inputMode="url" placeholder="https://" value={card.reviewUrl} onChange={event=>onChange({...card,reviewUrl:event.target.value.trim()})}/>
   {sources.reviewUrl&&sources.reviewUrl!==card.reviewUrl&&<Button variant="text" size="inline" textTone="accent" onClick={()=>onChange({...card,reviewUrl:sources.reviewUrl!})}>つないでいるGoogleのお店のページを使う</Button>}
  </Field>}
  {trigger==='anniversary_before'&&<FollowupCouponField accountId={accountId} off={sources.couponsOff} value={card.couponId} onChange={couponId=>onChange({...card,couponId})}/>}
 </div>
}

const couponPeriod=(item:BroadcastMessageAsset)=>`期限 ${String((item.publishedPayload??item.payload).endsAt??'')}`
function FollowupCouponField({accountId,off,value,onChange}:{accountId:string;off:boolean;value:string;onChange:(id:string)=>void}){
 const [items,setItems]=useState<BroadcastMessageAsset[]>([]),[status,setStatus]=useState<CandidatesStatus>('loading'),[attempt,setAttempt]=useState(0)
 useEffect(()=>{
  let live=true
  setItems([]);setStatus('loading')
  if(off)return
  void api.broadcastMessageAssets.list({accountId,kind:'coupon'}).then(result=>{if(!live)return;if(!result.success)throw new Error('unavailable');setItems(result.data);setStatus('ready')}).catch(()=>{if(live)setStatus('error')})
  return()=>{live=false}
 },[accountId,off,attempt])
 const candidates=useMemo(()=>deliverableCoupons(items,accountId),[items,accountId])
 const help='選ぶと、カードのボタンが「クーポンを見る」になります。選ばない時は「予約する」ボタンで送ります。送る直前にも確かめ、停止や期限切れの時は「予約する」ボタンに替えて送ります。'
 if(off)return <Field label="付けるクーポン" help={help} helpLabel="付けるクーポン" note="「一斉配信」がオフのため選べません"><TextField id={COUPON_FIELD} readOnly value={value?'選んだクーポンを付ける':'クーポンを付けない'}/></Field>
 return <Field htmlFor={COUPON_FIELD} label="付けるクーポン" help={help} helpLabel="付けるクーポン">
  <DeliverableAssetSelect id={COUPON_FIELD} entityKind="broadcast_asset" assetKind="coupon" accountId={accountId} aria-label="付けるクーポン" placeholder="クーポンを付けない" leadingOption={{value:'',label:'クーポンを付けない'}}
   candidates={candidates} allAssets={items} candidatesStatus={status} value={value} describe={couponPeriod} onChange={asset=>onChange(asset?.id??'')}/>
  {status==='error'&&<Button variant="text" size="inline" textTone="accent" onClick={()=>setAttempt(count=>count+1)}>クーポンをもう一度読み込む</Button>}
 </Field>
}
