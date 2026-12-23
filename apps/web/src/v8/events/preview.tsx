'use client'

import { DetailPage } from '@/components/templates'

/*
 * U お客様表示確認（管理画面-29 §5）。
 * 公開条件で申込画面を確認する。運営向けの注記は帯に1本だけ置き、
 * 本文にはお客様に見える内容だけを出す。
 */

import { Suspense, useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useResponseGate } from '@/lib/use-response-gate'
import { useAccount } from '@/contexts/account-context'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import TargetMissing from '@/components/shared/target-missing'
import {
  eventsApi,
  type EventDetail,
} from '@/lib/api'
import { api } from '@/lib/api'
import { DEFAULT_CUSTOMER_LOOK, PREVIEW_CONFIG, readPreviewConfig, type CustomerLook, type PreviewEvent } from '@line-crm/shared'
import CustomerBookingPreview from '@/components/shared/customer-booking-preview'
import { loadPreviewImage } from '@/lib/preview-image'

function PreviewInner({ eventId }: { eventId: string }) {
  const { selectedAccountId, selectedAccount } = useAccount()
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'not-found'>('loading')
  const [event, setEvent] = useState<EventDetail | null>(null)
  const [look,setLook] = useState<CustomerLook>(DEFAULT_CUSTOMER_LOOK)
  const [phoneEvent,setPhoneEvent] = useState<PreviewEvent|null>(null)
  const [standardLook,setStandardLook] = useState(false)
  const [invalidSlots,setInvalidSlots] = useState(false)
  const [imageMissing,setImageMissing] = useState(false)

  /* WEB320：アカウント・イベントを変えたら、前の遅い応答を捨てる。 */
  const gate = useResponseGate()
  const refresh = useCallback(async () => {
    const token = gate.begin()
    if (!selectedAccountId) return
    setStatus('loading')
    try {
      const [detail, slotList, customerLook] = await Promise.all([
        eventsApi.getEvent(selectedAccountId, eventId),
        eventsApi.listSlots(selectedAccountId, eventId),
        api.accountSettings.getCustomerLook(selectedAccountId).then(result => {
          if (!result.success) throw new Error('customer_look_unavailable')
          return { look: result.data.look, fallback: false }
        }).catch((error: unknown) => {
          if ((error as { status?: number }).status === 403) return { look: DEFAULT_CUSTOMER_LOOK, fallback: true }
          throw error
        }),
      ])
      if (!gate.current(token)) return
      const activeSlots = slotList.items.filter(slot => slot.is_active === 1)
      const displaySlots = activeSlots.filter(slot => Number.isFinite(Date.parse(slot.starts_at))
        && Number.isFinite(Date.parse(slot.ends_at)) && Date.parse(slot.ends_at) > Date.parse(slot.starts_at))
      const image = await loadPreviewImage(detail.image_url)
      if (!gate.current(token)) return
      const previewEvent:PreviewEvent={name:detail.name,description:detail.description??null,image_url:image,venue_name:detail.venue_name??null,
        requires_approval:detail.requires_approval,waitlist_enabled:detail.waitlist_enabled??0,max_bookings_per_friend:detail.max_bookings_per_friend??null,
        description_centered:detail.description_centered,cancel_deadline_hours_before:detail.cancel_deadline_hours_before,
        slots:displaySlots.map(slot=>({id:slot.id,starts_at:slot.starts_at,ends_at:slot.ends_at,capacity:slot.capacity,remaining:slot.capacity==null?null:Math.max(0,slot.capacity-(slot.active_count??0))})),
      }
      const checked=readPreviewConfig({type:PREVIEW_CONFIG,kind:'event',look:customerLook.look,accountName:'お店',event:previewEvent})
      if(!checked?.event)throw new Error('event_preview_unavailable')
      setImageMissing(!!detail.image_url && !image)
      setPhoneEvent(checked.event)
      setLook(customerLook.look)
      setStandardLook(customerLook.fallback)
      setInvalidSlots(displaySlots.length !== activeSlots.length)
      setEvent(detail)
      setStatus('ready')
    } catch (error) {
      if (!gate.current(token)) return
      if ((error as { status?: number }).status === 404) {
        setStatus('not-found')
      } else {
        setStatus('error')
      }
    }
  }, [selectedAccountId, eventId, gate])

  useEffect(() => {
    void refresh()
  }, [refresh])

  if (!selectedAccountId) {
    return <ListState kind="empty" title="アカウントを選択してください。" />
  }
  if (status === 'loading') return <ListState kind="loading" />
  if (status === 'error') {
    return (
      <ListState
        kind="error"
        description="イベントは消えていません。開き直しても直らない場合はエラー報告へ。"
        action={<Button busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => refresh()}>開き直す</Button>}
      />
    )
  }
  if (status === 'not-found' || !event || !phoneEvent) {
    return (
      <TargetMissing
        kind="not-found"
        title="イベントが見つかりません"
        description="削除されたか、別のアカウントのイベントです。一覧から選び直してください。"
        backHref="/events"
        backLabel="イベント一覧へ戻る"
      />
    )
  }

  return (
    <DetailPage title="お客様表示の確認" actions={<Button href={`/events/edit?id=${eventId}`}>編集へ戻る</Button>}>
      <Notice tone="info" message="お客様に見える内容です。オンラインのURLは、確定した申込にだけ見せます。" />
      {standardLook ? <Notice tone="info" message="見た目の設定を見る権限がないため、標準の見た目で表示しています。イベントの内容は保存済みのものです。" /> : null}
      {invalidSlots ? <Notice tone="warn" message="開始・終了時刻が正しくない予約枠は見本に表示していません。編集画面で予約枠を確認してください。" /> : null}
      {imageMissing ? <Notice tone="warn" message="画像を見本に読み込めませんでした。画像を省略して表示しています。" /> : null}
      <CustomerBookingPreview look={look} accountId={selectedAccountId} accountName={selectedAccount?.name??'お店'} event={phoneEvent} />
    </DetailPage>
  )
}

function PreviewPageInner() {
  const params = useSearchParams()
  const id = params.get('id')
  const { selectedAccountId } = useAccount()
  if (!id) {
    return (
      <TargetMissing
        kind="unspecified"
        title="確認するイベントが指定されていません"
        description="一覧から、表示を確認するイベントを選び直してください。"
        backHref="/events"
        backLabel="イベント一覧へ戻る"
      />
    )
  }
  return <PreviewInner key={JSON.stringify([selectedAccountId, id])} eventId={id} />
}

export default function EventPreviewPage() {
  usePageTitle('お客様表示の確認')
  usePageCrumbs([{ label: 'イベント予約', href: '/events' }, { label: 'お客様表示の確認' }])
  return (
    <Suspense fallback={<ListState kind="loading" />}>
      <PreviewPageInner />
    </Suspense>
  )
}
