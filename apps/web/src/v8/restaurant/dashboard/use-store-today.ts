'use client'

import { jstDayStartIso } from '@/lib/jst-datetime'


/*
 * 「今日のお店」（E-1）が読む物をまとめて取る。
 *  - snapshot（店舗・卓・今日の予約の範囲）… 店舗と卓。
 *  - reservationsDay（選んでいる店の今日）… 今日の予約の表と数。30秒ごとに読み直す。
 *  - channels＋media-links … 予約サイト・グルメ媒体の一覧（名前と、設定で保存した店舗ページ・管理画面の URL）。
 *  - channel-close-tasks … 他の予約サイトの枠を閉じる知らせ。
 *  - openingHours … 営業時間（説明の行）。
 *  - Google の接続と未返信の口コミ。
 * どれかが読めなくても、読めた物だけで出す（読めなかった段は「読み込めませんでした」）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RestaurantChannelCloseTask, RestaurantOpeningDay } from '@line-crm/shared'
import { fetchApi } from '@/lib/api'
import { restaurantGoogleApi, type GoogleConnectionData, type GoogleReview } from '@/lib/restaurant-google-api'
import {
  restaurantTestApi,
  type RestaurantReservation,
  type RestaurantRotation,
  type RestaurantSnapshot,
  type RestaurantStore,
} from '@/lib/restaurant-test-api'
import { useTableDefinition } from '../booking-kit/use-table-definition'
import type { RestaurantTableDefinition } from '../booking-kit/table-definition'
import { toYmd } from '@/v8/restaurant/front-desk/public/slots/index'
import { readDeviceSnapshot, writeDeviceSnapshot } from '@/lib/device-read-snapshot'
import { denyPreviousView, isPreviousViewDenied, isViewDenied, usePreviousViewDenied } from '@/lib/previous-view-denied'
import { readPreviousViewOwner, usePreviousViewOwner } from '@/lib/previous-view-owner'
import { staffIdentityGeneration } from '@/lib/staff-identity-state'
import { slimStoreTodaySnapshot, type StoreTodaySnapshot } from './store-today-snapshot'

/** 前回の表示をこの端末に残す時間（ダッシュボードと同じ12時間）。 */
const STORE_TODAY_SNAPSHOT_MAX_AGE = 12 * 60 * 60 * 1000
/** 前回の表示の鍵。予約のお名前を含むので、本人と権限が同じ時だけ読めるように分ける。 */
export function storeTodaySnapshotKey(accountId: string, owner: string, day: string): string {
  return `store-today:${accountId}|${owner}|${day}`
}

/** 予約サイト・グルメ媒体の1行。リンク（店舗ページ・管理画面）は「予約サイト・グルメ媒体」の設定（media-links）で保存したもの。 */
export type StoreMedium = {
  code: string
  name: string
  storePageUrl?: string | null
  adminUrl?: string | null
}

type ChannelRow = { code: string; name: string; receiveMethod?: string; storePageUrl?: string | null; adminUrl?: string | null }

export type StoreToday = {
  accountId: string
  tableDefinition?: RestaurantTableDefinition
  snapshot: RestaurantSnapshot | null
  store: RestaurantStore | null
  today: RestaurantReservation[] | null
  rotation: RestaurantRotation | null
  media: StoreMedium[] | null
  closeTasks: RestaurantChannelCloseTask[] | null
  hours: RestaurantOpeningDay[] | null
  google: GoogleConnectionData | null
  latestReview: GoogleReview | null
  /** いちばん古い未返信の口コミ（「最長 N日前」）。 */
  oldestReview: GoogleReview | null
  /** 現在のアカウントの初回の店舗確認が終わったか。 */
  settled?: boolean
  /** 最新を読み終えるまで、この端末に残した前回の表示を出している。 */
  showingPrevious?: boolean
  /** サーバーで確かめた、いま選んでいる店。確かめ終わるまで・確かめられない時は空。 */
  confirmedStoreId?: string
  loading: boolean
  error: unknown
  updatedAt: Date | null
  reload: () => Promise<void>
  /** 今日の予約の読み取りだけの結果。媒体や知らせを読めない時も、予約が読めていれば入る。どの店の何日の物かを一緒に持つ。 */
  dayReservations?: DayReservations | null
  /** 最後の今日の予約の読み取りに失敗した。dayReservations が残っていても最新ではない。 */
  dayReservationsFailed?: boolean
}

export type DayReservations = {
  accountId: string
  storeId: string
  /** 読んだ予約の日（YYYY-MM-DD）。 */
  day: string
  rows: RestaurantReservation[]
  readAt: Date
  /** この端末に残した前回の内容。 */
  previous: boolean
}

/** 受信の口だけの物（手入力・レストランボード・レス在庫）は媒体の一覧に出さない。 */
export function toMedia(rows: ChannelRow[]): StoreMedium[] {
  return rows
    .filter((row) => row.receiveMethod !== 'manual' && row.receiveMethod !== 'direct')
    .map((row) => ({ code: row.code, name: row.name, storePageUrl: row.storePageUrl ?? null, adminUrl: row.adminUrl ?? null }))
}

type MediaLinkRow = { code: string; name: string; pageUrl: string | null; loginUrl: string | null }

/**
 * 受け取りの一覧（channels）に、設定で保存した店舗ページ・管理画面の URL（media-links）を重ねる。
 * 受け取りの一覧に無いグルメ媒体（予約を受けない）も、URL があれば末尾に足す。
 */
export function mergeMediaLinks(media: StoreMedium[], links: MediaLinkRow[]): StoreMedium[] {
  const byCode = new Map(links.map((link) => [link.code, link]))
  const merged = media.map((m) => {
    const link = byCode.get(m.code)
    return link ? { ...m, name: link.name || m.name, storePageUrl: link.pageUrl ?? m.storePageUrl ?? null, adminUrl: link.loginUrl ?? m.adminUrl ?? null } : m
  })
  for (const link of links) {
    if (media.some((m) => m.code === link.code)) continue
    if (!link.pageUrl && !link.loginUrl) continue
    merged.push({ code: link.code, name: link.name, storePageUrl: link.pageUrl, adminUrl: link.loginUrl })
  }
  return merged
}

/** 店の媒体（名前＋保存した URL）。両方を確認し、取得失敗は呼び出し側へ渡す。 */
export async function loadStoreMedia(accountId: string, storeId: string): Promise<StoreMedium[]> {
  const [channels, links] = await Promise.all([
    fetchApi<{ success: true; data: ChannelRow[] }>(`/api/restaurant-test/channels?account_id=${encodeURIComponent(accountId)}&storeId=${encodeURIComponent(storeId)}`)
      .then((res) => {
        if (!Array.isArray(res?.data)) throw new Error('invalid_channels_response')
        return toMedia(res.data)
      }),
    Promise.resolve().then(() => restaurantTestApi.mediaLinks(accountId, storeId)).then((res) => {
      if (!Array.isArray(res?.data)) throw new Error('invalid_media_links_response')
      return res.data as MediaLinkRow[]
    }),
  ])
  return mergeMediaLinks(channels, links)
}

/** 確認できない選択を別店舗の操作に置き換えない。 */
export function selectAccountStore(stores: RestaurantStore[], accountId: string, selected: string | undefined): string | null {
  const owned = stores.filter((store) => store.line_account_id === accountId && store.status !== 'archived')
  if (selected) {
    if (owned.some((store) => store.id === selected)) return selected
    throw new Error('選択中の店舗を確認できません。店舗の選択を確認してください。')
  }
  if (owned.length > 1) throw new Error('店舗を選択してください。')
  return owned[0]?.id ?? null
}

export function useStoreToday(accountId: string | null): StoreToday {
  const [snapshot, setSnapshot] = useState<RestaurantSnapshot | null>(null)
  const [storeSelection, setStoreSelection] = useState<{ account: string; id: string } | null>(null)
  // いま選んでいる店だけを先に確かめた結果。前回の表示を出してよいかにだけ使い、操作の店は storeSelection で決める。
  const [confirmedSelection, setConfirmedSelection] = useState<{ account: string; id: string } | null>(null)
  const storeId = storeSelection?.account === accountId ? storeSelection.id : ''
  const scope = useRef({ accountId, generation: 0 })
  if (scope.current.accountId !== accountId) scope.current = { accountId, generation: scope.current.generation + 1 }
  const snapshotRequest = useRef(0)
  const storeRequest = useRef(0)
  const { begin, accept, tableDefinition } = useTableDefinition(accountId, snapshot)
  const [today, setToday] = useState<RestaurantReservation[] | null>(null)
  const [dayRead, setDayRead] = useState<DayReservations | null>(null)
  const dayReadRef = useRef(dayRead)
  dayReadRef.current = dayRead
  const [dayReadFailed, setDayReadFailed] = useState(false)
  const [rotation,setRotation]=useState<RestaurantRotation|null>(null)
  const [media, setMedia] = useState<StoreMedium[] | null>(null)
  const [closeTasks, setCloseTasks] = useState<RestaurantChannelCloseTask[] | null>(null)
  const [hours, setHours] = useState<RestaurantOpeningDay[] | null>(null)
  const [google, setGoogle] = useState<GoogleConnectionData | null>(null)
  const [latestReview, setLatestReview] = useState<GoogleReview | null>(null)
  const [oldestReview, setOldestReview] = useState<GoogleReview | null>(null)
  const [settledGeneration, setSettledGeneration] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const latest = useRef<{ snapshot: RestaurantSnapshot | null; hours: RestaurantOpeningDay[] | null }>({ snapshot: null, hours: null })
  latest.current = { snapshot, hours }

  const range = useMemo(() => {
    const now = new Date()
    return { from: jstDayStartIso(now), to: jstDayStartIso(now, 1) }
  }, [])

  /* 店舗を確認できないときは別の店を自動選択しない。 */
  const loadSnapshot = useCallback(async () => {
    const generation = scope.current.generation
    const request = ++snapshotRequest.current
    storeRequest.current += 1
    const definitionRequest = begin(accountId)
    if (!accountId) {
      setSnapshot(null)
      setStoreSelection(null)
      setToday(null)
      setRotation(null)
      setMedia(null)
      setCloseTasks(null)
      setHours(null)
      setError(null)
      setUpdatedAt(null)
      setLoading(false)
      setSettledGeneration(generation)
      return
    }
    setLoading(true)
    try {
      const current = () => generation === scope.current.generation && request === snapshotRequest.current
      const context = Promise.resolve().then(() => restaurantTestApi.storeContext(accountId))
      void context.then((result) => {
        const id = result.data.selectedStore?.id
        if (current()) setConfirmedSelection(id ? { account: accountId, id } : null)
      }).catch(() => { if (current()) setConfirmedSelection(null) })
      const [snapshotResult, contextResult] = await Promise.allSettled([
        restaurantTestApi.snapshot(accountId, { from: range.from, to: range.to, limit: 500, offset: 0 }),
        context,
      ])
      if (generation !== scope.current.generation || request !== snapshotRequest.current) return
      if (snapshotResult.status === 'rejected') throw snapshotResult.reason
      const snap = snapshotResult.value
      setSnapshot(snap.data)
      accept(definitionRequest, snap.data)
      if (contextResult.status === 'rejected') throw contextResult.reason
      const selected = selectAccountStore(snap.data.stores, accountId, contextResult.value.data.selectedStore?.id)
      setStoreSelection(selected ? { account: accountId, id: selected } : null)
      setConfirmedSelection(selected ? { account: accountId, id: selected } : null)
      setError(null)
      return selected
    } catch (caught) {
      if (generation === scope.current.generation && request === snapshotRequest.current) {
        if (isViewDenied(caught)) { denyPreviousView(accountId); setSnapshot(null); setDayRead(null) }
        setStoreSelection(null); setConfirmedSelection(null); setError(caught)
      }
    } finally {
      if (generation === scope.current.generation && request === snapshotRequest.current) { setLoading(false); setSettledGeneration(generation) }
    }
  }, [accountId, range, begin, accept])

  const loadStore = useCallback(async () => {
    if (!accountId || !storeId) return
    const generation = scope.current.generation
    const request = ++storeRequest.current
    const session = staffIdentityGeneration()
    const day = toYmd(new Date())
    const readDay = async () => {
      const current = () => generation === scope.current.generation && request === storeRequest.current
      try {
        const res = await restaurantTestApi.reservationsDay(accountId, storeId, day)
        if (!Array.isArray(res.data?.reservations)) throw new Error('invalid_store_response')
        if (current()) { setDayRead({ accountId, storeId, day, rows: res.data.reservations, readAt: new Date(), previous: false }); setDayReadFailed(false) }
        return res
      } catch (caught) {
        if (current()) {
          setDayReadFailed(true)
          // 見る権限が無くなった人には、前に読めた内容も出さない。
          if (isViewDenied(caught)) setDayRead(null)
        }
        throw caught
      }
    }
    try {
      const [rotation, reservations, media, tasks] = await Promise.all([
        Promise.resolve().then(()=>restaurantTestApi.rotation(accountId,storeId,day)).then(r=>r.data).catch(()=>null),
        readDay(),
        loadStoreMedia(accountId, storeId),
        restaurantTestApi.channelCloseTasks(accountId, storeId),
      ])
      if (!Array.isArray(tasks.data)) throw new Error('invalid_store_response')
      if (generation !== scope.current.generation || request !== storeRequest.current) return
      setRotation(rotation); setToday(reservations.data.reservations); setMedia(media); setCloseTasks(tasks.data)
      setError(null); setUpdatedAt(new Date())
      const shownSnapshot = latest.current.snapshot
      const reader = readPreviousViewOwner()
      if (shownSnapshot && reader && !isPreviousViewDenied(accountId) && session === staffIdentityGeneration()) writeDeviceSnapshot<StoreTodaySnapshot>(storeTodaySnapshotKey(accountId, reader, day), slimStoreTodaySnapshot({ snapshot: shownSnapshot, storeId, today: reservations.data.reservations, rotation, media, closeTasks: tasks.data, hours: latest.current.hours }))
    } catch (caught) {
      if (generation !== scope.current.generation || request !== storeRequest.current) return
      // どれかを見る権限が無いと分かったら、まとめて読んだ物と控えの両方を消す。
      if (isViewDenied(caught)) { denyPreviousView(accountId); setToday(null); setRotation(null); setMedia(null); setCloseTasks(null) }
      setError(caught)
    }

  }, [accountId, storeId])

  useEffect(() => {
    setSnapshot(null)
    setStoreSelection(null)
    setConfirmedSelection(null)
    setError(null)
    setUpdatedAt(null)
    void loadSnapshot()
  }, [loadSnapshot])

  // 前回の表示（この端末に12時間）。同じ本人・同じ権限の物だけを、最新の店舗の確認と今日の予約が届くまでの間だけ出す。
  const owner = usePreviousViewOwner()
  // 最新を読めた後に店の確認からやり直す時は、入場時の控えではなく、読めた時に残した控えを読み直す。
  const unread = updatedAt === null
  const previousRead = useMemo(() => {
    if (!accountId || !owner || !unread) return null
    const day = toYmd(new Date())
    const stored = readDeviceSnapshot<StoreTodaySnapshot>(storeTodaySnapshotKey(accountId, owner, day), STORE_TODAY_SNAPSHOT_MAX_AGE)
    return stored ? { ...stored, day } : null
  }, [accountId, owner, unread])
  const previousDenied = usePreviousViewDenied(accountId)
  const previous = previousRead?.value ?? null

  useEffect(() => {
    let current = true
    let hoursSeq = 0
    setToday(null)
    // 店の確かめ直しに失敗して同じ店へ戻る間は、読めていた今日の予約を「最新でない」印つきで残す。ほかの店・アカウントの物は残さない。
    const kept = dayReadRef.current && dayReadRef.current.accountId === accountId && (!storeId || dayReadRef.current.storeId === storeId) ? dayReadRef.current : null
    setDayRead(kept)
    setDayReadFailed(kept !== null)
    setRotation(null)
    setMedia(null)
    setCloseTasks(null)
    setHours(null)
    setUpdatedAt(null)
    if (!accountId || !storeId) return
    void loadStore()
    const loadHours = () => {
      const seq = ++hoursSeq
      return restaurantTestApi.openingHours(accountId, storeId, toYmd(new Date()))
        .then((res) => { if (current && seq === hoursSeq) setHours(res.data.hours ?? null) })
        .catch(() => { if (current && seq === hoursSeq) setHours(null) })
    }
    void loadHours()
    const timer = setInterval(() => { void loadStore(); void loadHours() }, 30_000)
    return () => { current = false; clearInterval(timer) }
  }, [accountId, storeId, loadStore])

  useEffect(() => {
    let current = true
    setGoogle(null)
    setLatestReview(null)
    setOldestReview(null)
    if (!accountId) return
    void restaurantGoogleApi.connection(accountId).then((res) => {
      if (!current) return
      setGoogle(res)
      if (res.connection.status === 'connected' && res.summary.unrepliedCount > 0) {
        void restaurantGoogleApi.listReviews(accountId, { filter: 'unreplied', order: 'newest', perPage: 1 })
          .then((list) => { if (current) setLatestReview(list.reviews[0] ?? null) })
          .catch(() => { /* 口コミが読めないときは件数だけ出す */ })
        void restaurantGoogleApi.listReviews(accountId, { filter: 'unreplied', order: 'oldest', perPage: 1 })
          .then((list) => { if (current) setOldestReview(list.reviews[0] ?? null) })
          .catch(() => { /* 古さが読めないときは札を出さない */ })
      }
    }).catch(() => { if (current) setGoogle(null) })
    return () => { current = false }
  }, [accountId])

  // 最新の今日の予約が届くまで、いま選んでいる店と同じと確かめた時だけ前回の表示を出す。確かめ終わるまで・確かめられない時は出さない。
  const confirmedStoreId = confirmedSelection && confirmedSelection.account === accountId ? confirmedSelection.id : ''
  const showingPrevious = Boolean(previous) && !previousDenied && !updatedAt && confirmedStoreId !== '' && previous!.storeId === confirmedStoreId && (!storeId || storeId === confirmedStoreId)
  const shownSnapshot = snapshot ?? (showingPrevious ? previous!.snapshot : null)
  const shownStoreId = storeId || (showingPrevious ? previous!.storeId : '')
  const store = shownSnapshot?.stores.find((s) => s.id === shownStoreId) ?? null

  const reload = useCallback(async () => { const selected = await loadSnapshot(); if (selected && selected === storeId) await loadStore() }, [loadSnapshot, loadStore, storeId])

  const pick = <T,>(fresh: T | null, old: T | null | undefined): T | null => fresh ?? (showingPrevious ? old ?? null : null)
  const dayReservations: DayReservations | null = dayRead && dayRead.accountId === accountId && (dayRead.storeId === shownStoreId || (!shownStoreId && Boolean(error))) ? dayRead
    : showingPrevious && accountId && Array.isArray(previous!.today) ? { accountId, storeId: previous!.storeId, day: previousRead!.day, rows: previous!.today, readAt: new Date(previousRead!.savedAt), previous: true } : null
  return {
    dayReservations, dayReservationsFailed: dayReadFailed, confirmedStoreId,
    accountId: accountId ?? '', tableDefinition, snapshot: shownSnapshot, store,
    today: pick(today, previous?.today), rotation: pick(rotation, previous?.rotation), media: pick(media, previous?.media),
    closeTasks: pick(closeTasks, previous?.closeTasks), hours: pick(hours, previous?.hours),
    google, latestReview, oldestReview,
    settled: settledGeneration === scope.current.generation || showingPrevious,
    // 前回の表示を出している間は、表は「読み込み中」にせず前回の内容を出す（操作は最新を読んでから）。
    loading: loading && !showingPrevious, error, updatedAt, reload, showingPrevious,
  }
}
