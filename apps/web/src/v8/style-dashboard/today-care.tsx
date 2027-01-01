'use client'
import { useEffect, useState, type ReactNode } from 'react'
import { withHonorific, type StyleDashboardSidebar } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { ReservationAllergyTodayList, type ReservationCourseRef } from '@/components/shared/reservation-allergy-notice'
import { formatDate, formatNumber } from '@/lib/format'
import { jstDayStartIso } from '@/lib/jst-datetime'
import { allergyCountText, allergyNoticeListItems, collectTodayAllergies, type TodayAllergies } from '@/v8/restaurant/reservations/public/today-care/index'
import { hm } from '@/v8/restaurant/reservations/public/format/index'
import type { StoreToday } from '@/v8/restaurant/dashboard/public/use-store-today/index'
import { jstToday } from './date-range'
import type { StyleSideCard } from './model'
import styles from './style-dashboard.module.css'

/*
 * 飲食の「今日の確認」の「今日気をつけること」。アレルギーの数え方・言葉・赤い表示は予約台帳の今日と同じ関数と部品を使う。
 * 元は今の店の今日の予約（台帳と同じ口。30秒ごとに読み直す）。店か日が違う物は使わない。
 * 読めない・確認中を「なし」「0件」「—」にしない。前回の内容は、いつの物かと確認中・確認できないことを必ず添える。
 * 記念日と無断歴は集計の口が返した人だけを、読めた予約と突き合わせて出す。返らない時・該当がない時は行を置かない。
 */

type Attention = StyleDashboardSidebar['attention'][number]
type Person = { id: string; text: string }
export type TodayCareState = {
  /** latest＝最新を読めた、updating＝最新を確認している、failed＝最新を読めない、denied＝見る権限が無い。 */
  kind: 'latest' | 'updating' | 'failed' | 'denied'
  allergies: TodayAllergies | null
  anniversaries: Person[]
  noShows: Person[]
  /** 出している予約を読んだ時刻。 */
  readAt: Date | null
}
const EMPTY = { allergies: null, anniversaries: [], noShows: [], readAt: null }

type CareSource = Pick<StoreToday, 'accountId' | 'store' | 'loading' | 'error' | 'dayReservations' | 'dayReservationsFailed'>

/** @param access 予約を見られるか。役割を確かめている間は null。 */
export function resolveTodayCare({ store, courses, sidebar, today, access }: {
  store: CareSource
  courses: readonly ReservationCourseRef[]
  /** 最新の集計だけを渡す（前回の集計は渡さない）。 */
  sidebar?: StyleDashboardSidebar
  today: string
  access: boolean | null
}): TodayCareState {
  if (access === null) return { kind: 'updating', ...EMPTY }
  if (!access) return { kind: 'denied', ...EMPTY }
  const day = store.dayReservations
  // 店の確かめ直しに失敗した間は、この画面で読めていた予約だけを「確認できません」と添えて残す。
  const sameStore = store.store ? day?.storeId === store.store.id : Boolean(store.error) && day?.previous === false
  const mine = day && sameStore && day.accountId === store.accountId && day.day === today ? day : null
  const failed = Boolean(store.dayReservationsFailed || store.error)
  // 予約だけは読めていれば、媒体や知らせの失敗では「確認できない」にしない。
  const kind = mine && store.store && !mine.previous && !store.dayReservationsFailed ? 'latest' : failed ? 'failed' : mine || store.loading || store.store ? 'updating' : 'failed'
  if (!mine) return { kind, ...EMPTY }
  const rows = mine.rows.filter((row) => row.store_id === mine.storeId)
  // 端末に残した前回の予約はアレルギーを持たない。数えると「なし」や「未回答」に見えるので、最新を読むまで数えない。
  const allergies = mine.previous ? null : collectTodayAllergies(rows, courses)
  const flagged = sidebar?.today === today && Array.isArray(sidebar.attention) ? sidebar.attention : []
  const people = (pick: (item: Attention) => boolean): Person[] => {
    const ids = new Set(flagged.filter(pick).map((item) => item.id))
    return rows.filter((row) => ids.has(row.id) && !['cancelled', 'no_show'].includes(row.status)).map((row) => ({ id: row.id, text: `${hm(row.starts_at)} ${withHonorific(row.customer_name, 'さま')}` }))
  }
  return { kind, allergies, anniversaries: people((item) => item.anniversary === true), noShows: people((item) => item.noShowHistory === true), readAt: mine.readAt }
}

const answerText = ({ none, unset }: TodayAllergies) => [none ? `なし ${formatNumber(none)}件` : '', unset ? `未回答 ${formatNumber(unset)}件` : ''].filter(Boolean).join('・')
const names = (people: readonly string[]) => `（${people.join('・')}）`

/** 閉じている時の要約。注意が要る人は件数と名前の全部を出す。 */
export function todayCareSummary(care: TodayCareState): NonNullable<StyleSideCard['summary']> {
  if (care.kind === 'denied') return { text: '予約を見る権限がないため、確認できません', tone: 'warning' }
  const { allergies } = care
  const unreadable = (allergies?.items ?? []).filter(({ notice }) => notice.kind === 'unreadable')
  const found = [
    allergies?.items.length ? `${allergyCountText(allergies.items.length)}${names(allergies.items.map(({ item }) => withHonorific(item.customer_name, 'さま')))}` : '',
    unreadable.length ? `うち友だち情報を確認できません ${formatNumber(unreadable.length)}件${names(unreadable.map(({ item }) => withHonorific(item.customer_name, 'さま')))}` : '',
    care.noShows.length ? `無断歴 ${formatNumber(care.noShows.length)}件${names(care.noShows.map((p) => p.text))}` : '',
    care.anniversaries.length ? `記念日 ${formatNumber(care.anniversaries.length)}件${names(care.anniversaries.map((p) => p.text))}` : '',
  ].filter(Boolean)
  const tone = allergies?.items.length ? 'danger' : 'warning'
  if (care.kind !== 'latest') {
    const lead = care.kind === 'failed' ? 'アレルギーの最新を確認できません' : 'アレルギーの最新を確認しています'
    return { text: found.length && care.readAt ? `${lead}・${formatDate(care.readAt, { style: 'time' })} 時点：${found.join('・')}` : lead, tone: found.length ? tone : care.kind === 'failed' ? 'warning' : undefined }
  }
  if (!allergies) return { text: 'アレルギーの最新を確認できません', tone: 'warning' }
  const quiet = allergies.unset ? `アレルギー：${answerText(allergies)}` : allergies.none ? 'アレルギーはありません' : '今日の予約はありません'
  if (!found.length) return { text: quiet, empty: !allergies.unset }
  return { text: [...(allergies.items.length ? [] : [quiet]), ...found].join('・'), tone }
}

/** 「今日気をつけること」へ読めた内容を重ねる。項目が無い組み立て（集計の口が読めない時）にも必ず足す。 */
export function withTodayCare(cards: StyleSideCard[], care: TodayCareState): StyleSideCard[] {
  const count = new Set([...(care.allergies?.items ?? []).map(({ item }) => item.id), ...care.noShows.map((p) => p.id), ...care.anniversaries.map((p) => p.id)]).size
  const fill = (card: StyleSideCard): StyleSideCard => ({ ...card, rows: [], summary: todayCareSummary(care), summaryWrap: true, count: count || undefined, unreadable: care.kind === 'failed' || care.kind === 'denied', pending: care.kind === 'updating' })
  return cards.some((card) => card.id === 'care') ? cards.map((card) => (card.id === 'care' ? fill(card) : card)) : [...cards, fill({ id: 'care', title: '今日気をつけること', rows: [] })]
}

export function TodayCareBody({ care, onRetry }: { care: TodayCareState; onRetry: () => void }): ReactNode {
  const { allergies, readAt } = care
  if (care.kind === 'denied') return <p className={styles.todayNote}>予約を見る権限がないため、確認できません。</p>
  const shown = Boolean(allergies && (allergies.items.length || care.noShows.length || care.anniversaries.length))
  const at = shown && readAt ? `表示は ${formatDate(readAt, { style: 'time' })} の内容です。` : ''
  const quiet = allergies && care.kind === 'latest' ? allergies.none + allergies.unset === 0 ? (allergies.items.length ? '' : '今日の予約はありません') : allergies.items.length ? `ほかの予約のアレルギー：${answerText(allergies)}` : allergies.unset ? `アレルギー：${answerText(allergies)}` : 'アレルギーはありません' : ''
  return (
    <div className={styles.todayCare}>
      {care.kind === 'failed' ? <Notice tone="danger" density="compact" message={`アレルギーの最新を確認できません。${at || '予約台帳で確かめてください。'}`} action={<Button variant="text" size="inline" onClick={onRetry}>もう一度読み込む</Button>} /> : null}
      {care.kind === 'updating' ? <p className={styles.todayNote} role="status">{`アレルギーの最新を確認しています。${at}`}</p> : null}
      {allergies ? <ReservationAllergyTodayList items={allergyNoticeListItems(allergies.items)} /> : null}
      {quiet ? <p className={styles.todayNote}>{quiet}</p> : null}
      {care.noShows.length ? <p className={styles.todayNote}>{`無断歴あり：${care.noShows.map((p) => p.text).join('・')}`}</p> : null}
      {care.anniversaries.length ? <p className={styles.todayNote}>{`記念日：${care.anniversaries.map((p) => p.text).join('・')}`}</p> : null}
    </div>
  )
}

/** 店の暦の今日。開いたまま0時を越えたら進め、昨日の予約を今日の物として残さない。 */
function useCurrentDay(): string {
  const [day, setDay] = useState(jstToday)
  useEffect(() => {
    const sync = () => setDay(jstToday())
    const midnight = setTimeout(sync, Math.max(0, Date.parse(jstDayStartIso(new Date(), 1)) - Date.now()) + 50)
    // 端末が眠っていた時は上の時刻を過ぎるので、戻った時と定期にも確かめる。
    const timer = setInterval(sync, 30_000)
    document.addEventListener('visibilitychange', sync)
    return () => { clearTimeout(midnight); clearInterval(timer); document.removeEventListener('visibilitychange', sync) }
  }, [day])
  return day
}

export function useTodayCare(source: { store: CareSource; courses: readonly ReservationCourseRef[]; sidebar?: StyleDashboardSidebar; access: boolean | null }): TodayCareState {
  const { store, courses, sidebar, access } = source
  const today = useCurrentDay()
  return resolveTodayCare({ store, courses, sidebar, today, access })
}
