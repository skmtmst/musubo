'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Bell, CalendarDays, CircleCheck, Clock, MapPin, Users } from 'lucide-react'
import { eventsApi, type EventListItem, type EventSlot } from '@/lib/api'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import type { DetailActionsProps } from '@/components/shared/detail-actions'
import { DetailChecklist, DetailContent, DetailFacts, DetailMedia, DetailStat, DetailStats } from '@/components/shared/detail-content'
import { EVENT_CANCEL_DEADLINE_OPTIONS, deadlineOptionsWithSaved, deadlineSelectValue } from '@/components/events/event-draft-shared'
import { eventRowState, type EventRowState } from './attention'
import { eventPublishChecklist } from './publish-requirements'
import { jstDay, jstTime } from './shared'

/*
 * 一覧の右の欄（イベント1件）。組み立ては 要点（画像）→ 状態と次にすること → 開催の内容 → 状態に合うボタン。
 * 名前と状態の札は欄の頭（DetailPanel）に置き、本文で名前を繰り返さない。日時と場所も頭に詰めず、開催の内容で1行ずつ出す。
 */

/** 開いた行の回（終わりの時刻と「ほか N 回」）。一覧の応答に無いので、開いたときに申込者の画面と同じ最小の口で読む。 */
export function useEventDrawerSlots(accountId: string | null, eventId: string | null): { slots: EventSlot[] | null; failed: boolean; retrying: boolean; retry: () => void } {
  const [state, setState] = useState<{ key: string; slots: EventSlot[]; status: 'ready' | 'error' } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [retrying, setRetrying] = useState(false)
  const key = accountId && eventId ? `${accountId}:${eventId}` : ''
  useEffect(() => {
    if (!accountId || !eventId) return
    let alive = true
    eventsApi.listOccurrenceSelector(accountId, eventId)
      .then(result => { if (alive) setState({ key: `${accountId}:${eventId}`, slots: result.items ?? [], status: 'ready' }) })
      // 読めないときは日時を一覧の値で出し、終わりの時刻と回の数が無いことを欄の中で知らせる。
      .catch(() => { if (alive) setState({ key: `${accountId}:${eventId}`, slots: [], status: 'error' }) })
      .finally(() => { if (alive) setRetrying(false) })
    return () => { alive = false }
  }, [accountId, eventId, attempt])
  /* 読み直すのは回だけ。読めるまでは前の内容（一覧の日時など）を消さない。 */
  const retry = useCallback(() => { setRetrying(true); setAttempt(n => n + 1) }, [])
  const shown = state && state.key === key ? state : null
  return { slots: shown ? shown.slots : null, failed: shown?.status === 'error', retrying, retry }
}

/** 一覧の行と同じ「次の回、無ければ直近の過去の回」。 */
function shownStart(item: EventListItem): string | null {
  return item.next_slot_starts_at ?? item.latest_past_slot_starts_at ?? null
}

/** 日時の行。「12/30（水）18:00〜21:00」と「ほか N 回」は、それぞれ単語の途中で折らない。 */
function scheduleText(item: EventListItem, slots: EventSlot[] | null): ReactNode {
  const start = shownStart(item)
  if (!start) return null
  const active = (slots ?? []).filter(slot => slot.is_active !== 0)
  const same = active.find(slot => Date.parse(slot.starts_at) === Date.parse(start))
  const end = same && jstDay(same.ends_at) === jstDay(start) ? `〜${jstTime(same.ends_at)}` : ''
  const now = Date.now()
  const others = active.filter(slot => slot !== same && Date.parse(slot.starts_at) > now).length
  return <><span className="whitespace-nowrap">{`${jstDay(start)}${jstTime(start)}${end}`}</span>{others > 0 ? <>{'　'}<span className="whitespace-nowrap">{`ほか ${others}回`}</span></> : null}</>
}

/** 申込の条件。「1人 N件まで」は単語の途中で折らない。 */
function conditionText(item: EventListItem): ReactNode {
  const who = item.visible_tag_id ? `「${item.visible_tag_name ?? '消えたタグ'}」の友だちだけ` : '友だち全員'
  return item.max_bookings_per_friend ? <>{who}・<span className="whitespace-nowrap">{`1人 ${item.max_bookings_per_friend}件まで`}</span></> : who
}

function cancelText(item: EventListItem): string {
  const value = deadlineSelectValue(item.cancel_deadline_hours_before)
  return deadlineOptionsWithSaved(EVENT_CANCEL_DEADLINE_OPTIONS, item.cancel_deadline_hours_before).find(option => option.value === value)?.label ?? ''
}

function reminderText(item: EventListItem): string | null {
  const parts = [item.reminder_day_before_enabled === 1 ? '前日' : null, item.reminder_hours_before != null ? `${item.reminder_hours_before}時間前` : null].filter(Boolean)
  return parts.length ? parts.join('・') : null
}

/** 状態ごとの要点の一言。満席・一時停止・終了・中止で、いまどうなっているかを短く伝える。 */
const STATE_NOTE: Partial<Record<EventRowState, string>> = {
  full: '満席です。キャンセルが出ると、また申し込めます。',
  paused: '一時停止中です。お客さまの画面から申し込めません。再開は中身の画面からできます。',
  ended: '開催は終わりました。申込の記録は申込者の画面で見られます。',
  cancelled: '中止にしました。申込の記録は残っています。',
}

export function EventDrawerBody({ item, slots, slotsFailed = false, slotsRetrying = false, onRetrySlots, notice }: { item: EventListItem; slots: EventSlot[] | null; slotsFailed?: boolean; slotsRetrying?: boolean; onRetrySlots?: () => void; notice?: ReactNode }) {
  const state = eventRowState(item)
  const capacity = item.total_capacity
  const facts = [
    { id: 'schedule', icon: <CalendarDays size={16} />, label: '日時', value: scheduleText(item, slots) },
    { id: 'venue', icon: <MapPin size={16} />, label: '場所', value: item.venue_name },
    { id: 'condition', icon: <Users size={16} />, label: '申込の条件', value: conditionText(item) },
    { id: 'approval', icon: <CircleCheck size={16} />, label: '申込の承認', value: item.requires_approval !== 1 ? 'なし（申し込むとすぐ確定）' : Number.isFinite(item.approval_deadline_hours) ? `あり（申込から${item.approval_deadline_hours}時間以内に返事）` : 'あり（承認すると確定）' },
    { id: 'cancel', icon: <Clock size={16} />, label: '取り消し', value: cancelText(item) },
    { id: 'reminder', icon: <Bell size={16} />, label: 'お知らせ', value: reminderText(item) },
  ]
  return <DetailContent>
    <DetailMedia src={item.image_url} alt={`${item.name}の画像`} />
    {state === 'draft'
      ? <DetailChecklist label="公開に要るもの" remainingTitle={left => `公開まで、あと${left}つ`} doneTitle="公開できます" items={eventPublishChecklist(item)} />
      : <>
        {STATE_NOTE[state] ? <p className="text-body" data-event-state-note>{STATE_NOTE[state]}</p> : null}
        <DetailStats label="申込の状況">
          <DetailStat label="申込" value={item.total_active} unit={capacity != null ? `/ ${capacity}人` : '人'}
            progress={capacity != null && capacity > 0 ? { value: item.total_active, max: capacity, label: '申込の進み' } : undefined} />
          {item.requires_approval === 1
            ? <DetailStat label="承認待ち" value={item.pending_count} unit="件"
              action={item.pending_count > 0 ? <Button variant="text" size="inline" textTone="accent" href={`/events/bookings?id=${item.id}`}>確かめる →</Button> : undefined} />
            : null}
        </DetailStats>
      </>}
    {slotsFailed ? <Notice tone="danger" role="status" data-event-slots-failed
      heading="回の一覧を読み込めませんでした" message="終わりの時刻と回の数は出していません。日時は一覧の値です。"
      action={onRetrySlots ? <Button busy={slotsRetrying} onClick={onRetrySlots}>{slotsRetrying ? '読み込んでいます' : 'もう一度読み込む'}</Button> : undefined} /> : null}
    {notice}
    <DetailFacts title="開催の内容" rows={facts} />
  </DetailContent>
}

/**
 * 状態に合うボタン。下書き＝［続きを書く］だけ、一時停止＝［中身を見る］（再開はそこから）と［申込者を見る］、
 * 公開中・満席・終了・中止＝［中身を見る］と主ボタン［申込者を見る］。「…」の中身と権限の扱いは呼ぶ側のまま。
 */
export function eventDrawerActions(state: EventRowState, buttons: { edit: DetailActionsProps['primary']; applicants: DetailActionsProps['primary']; menuItems: DetailActionsProps['menuItems'] }): DetailActionsProps {
  const base = { permissionNeed: 'manager' as const, menuItems: buttons.menuItems }
  if (state === 'draft') return { ...base, primary: buttons.edit }
  if (state === 'paused') return { ...base, primary: buttons.edit, secondary: buttons.applicants }
  return { ...base, primary: buttons.applicants, secondary: buttons.edit }
}
