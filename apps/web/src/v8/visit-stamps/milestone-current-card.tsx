'use client'
import { useEffect, useRef, useState } from 'react'
import type { VisitStampIssuedCard, VisitStampOperationStatus, VisitStampWallet } from '@line-crm/shared'
import { notifyToast } from '@/components/shared/toast'
import { visitStampMilestoneApi } from '@/lib/visit-stamps-api'
import { loadAllPreviousCards } from './milestone'
import { MilestoneRevokeDialog, revocableCards } from './milestone-dialogs'
import { MilestoneNotices, MilestoneSummaryTable, type MilestoneSummaryRow } from './milestone-summary'
import { keyFor, operationOf, resumeOf, sameKey, unknownProgress, type HeldStampOperation, type StampOperationKey } from './held-operation-memory'

export type { HeldStampOperation, StampOperationKey } from './held-operation-memory'

/*
 * 店で手入力で選んだ友だちの、案A（紙のカードと同じ決まり）の今のカード。
 * 読むのは wallet（財布を作らない読み取り）と issues（発行したカードを最後まで）だけ。
 * 失効は「…」から1枚ずつ選ぶ。数はサーバーの値をそのまま出す。
 */

const newRequestId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`)

type Loaded = { wallet: VisitStampWallet; current: VisitStampIssuedCard | null; previous: VisitStampIssuedCard[] | null }

/** 「別の操作が進んでいる」の誤りから操作IDを取り出す。無ければ null。 */
export function pendingOperationId(error: unknown): string | null {
  const e = error as { code?: unknown; data?: { operationId?: unknown } } | null
  return e?.code === 'operation_pending' && typeof e.data?.operationId === 'string' ? e.data.operationId : null
}

const isWallet = (value: unknown): value is VisitStampWallet => !!value && typeof value === 'object'
  && (value as VisitStampWallet).rewardRule === 'milestone' && Array.isArray((value as VisitStampWallet).rewardGroups)

/**
 * 選んでいる人に関係なく、受け付け中の操作を「誰の・何の処理か」と［続ける］で出す。読む・続けるは控えの組だけで送る。
 * 状態を読めない時も帯と［続ける］を残す。終わったら onDone(組)（控えを消すのは組が一致する時だけ）。
 */
export function HeldOperationNotice({ held, onDone }: { held: HeldStampOperation; onDone: (key: StampOperationKey) => void }) {
  const key = held.key
  const [operation, setOperation] = useState<VisitStampOperationStatus | null>(null)
  const [resuming, setResuming] = useState<string | null>(null)
  const lock = useRef(false)
  const live = useRef(key)
  live.current = key
  const settle = (from: StampOperationKey, next: VisitStampOperationStatus | null) => {
    if (!sameKey(live.current, from)) return
    setOperation(next ?? unknownProgress(from.operationId))
    if (next && next.id === from.operationId && next.status !== 'pending') onDone(from)
  }
  useEffect(() => {
    const from = key
    setOperation(null)
    void operationOf(from).then((res) => settle(from, res?.data ?? null)).catch(() => settle(from, null))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 持っている操作の組が変わったときだけ読む
  }, [key.cardId, key.accountId, key.friendId, key.operationId])
  const resume = async () => {
    if (lock.current) return
    lock.current = true
    const from = key
    setResuming(from.operationId)
    try { settle(from, (await resumeOf(from))?.data ?? null) } catch { /* 帯を残し、もう一度［続ける］で進める */ } finally { lock.current = false; setResuming(null) }
  }
  if (!operation) return null
  return <MilestoneNotices rows={[{ friendId: key.friendId, friendName: held.friendName, wallet: { cardId: key.cardId, friendId: key.friendId, balance: 0, earnedTotal: 0, expiresAt: null }, previousCards: null }]}
    pending={[{ friendId: key.friendId, operation, what: held.what }]} resumingId={resuming} onResume={() => void resume()} />
}

type Watched = { key: StampOperationKey; status: VisitStampOperationStatus; what?: string }

export function MilestoneCurrentCard({ cardId, accountId, friendId, friendName, canManage, reloadKey, held, onHeldDone, onRevoked }: {
  cardId: string; accountId: string; friendId: string; friendName: string; canManage: boolean; reloadKey: number | string
  /** 画面の操作が受け付け中で返った控え。組（カード・店・お客さま）がこのカードと同じ時だけ、このカードの帯に出す。 */
  held?: HeldStampOperation | null
  /** 控えの操作が終わった（組をそのまま返す）。 */
  onHeldDone?: (key: StampOperationKey) => void
  onRevoked: () => void
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [watched, setWatched] = useState<Watched | null>(null)
  const [resuming, setResuming] = useState<string | null>(null)
  const [revoking, setRevoking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(newRequestId())
  const lock = useRef(false)
  // 読み込みの世代。再読み込みの後に届いた古い状態は捨てる。
  const generation = useRef(0)
  // 表示している相手。遅れて届いた状態は、組がこの相手と違えば捨てる。
  const target = useRef({ cardId, accountId, friendId })
  target.current = { cardId, accountId, friendId }
  const mine = held && keyFor(held.key, cardId, accountId, friendId) ? held : null
  const ownKey = (operationId: string): StampOperationKey => ({ operationId, cardId, accountId, friendId })

  const show = (key: StampOperationKey, status: VisitStampOperationStatus | null, what?: string) => {
    const now = target.current
    if (!keyFor(key, now.cardId, now.accountId, now.friendId)) return
    setWatched({ key, status: status ?? unknownProgress(key.operationId), what })
    if (status && status.id === key.operationId && status.status !== 'pending' && mine && sameKey(mine.key, key)) onHeldDone?.(key)
  }
  const watch = async (key: StampOperationKey, what?: string) => {
    const at = generation.current
    const res = await operationOf(key).catch(() => null)
    if (at === generation.current) show(key, res?.data ?? null, what)
  }

  const read = async (): Promise<Loaded | null> => {
    let res
    try { res = await visitStampMilestoneApi.wallet(cardId, accountId, friendId) } catch (error) {
      const id = pendingOperationId(error)
      if (id) await watch(ownKey(id))
      throw error
    }
    const wallet = res?.data?.wallet
    if (!isWallet(wallet)) return null
    if (!wallet.issuedCardId) return { wallet, current: null, previous: [] }
    try {
      const all = await loadAllPreviousCards(async (cursor) => (await visitStampMilestoneApi.issues(cardId, accountId, friendId, cursor)).data)
      return { wallet, current: all.find((card) => card.issuedCardId === wallet.issuedCardId) ?? null, previous: all.filter((card) => card.issuedCardId !== wallet.issuedCardId) }
    } catch {
      return { wallet, current: null, previous: null }
    }
  }

  useEffect(() => {
    let live = true
    generation.current += 1
    setLoaded(null)
    setWatched(null)
    void read().then((next) => { if (live) setLoaded(next) }).catch(() => { if (live) setLoaded(null) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 読む相手と再読み込みの合図だけで読み込む
  }, [cardId, accountId, friendId, reloadKey])

  useEffect(() => {
    if (mine) void watch(mine.key, mine.what)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 控えの組が変わったときだけ状態を読む
  }, [mine?.key.operationId, mine?.key.cardId, mine?.key.accountId, mine?.key.friendId])

  const resume = async (key: StampOperationKey, what?: string) => {
    if (lock.current) return
    lock.current = true
    setResuming(key.operationId)
    try {
      const res = await resumeOf(key)
      show(key, res?.data ?? null, what)
      if (res?.data && res.data.status !== 'pending' && keyFor(key, target.current.cardId, target.current.accountId, target.current.friendId)) setLoaded(await read().catch(() => null))
    } catch (error) {
      const id = pendingOperationId(error)
      if (id) await watch(ownKey(id))
    } finally { lock.current = false; setResuming(null) }
  }
  const operation = watched && keyFor(watched.key, cardId, accountId, friendId) ? watched : null
  const pending = operation ? [{ friendId, operation: operation.status, what: operation.what }] : []
  const notices = (rows: readonly MilestoneSummaryRow[]) => <MilestoneNotices rows={rows} pending={pending} resumingId={resuming} onResume={() => { if (operation) void resume(operation.key, operation.what) }} />

  if (!loaded) return operation ? notices([{ friendId, friendName, wallet: { cardId, friendId, balance: 0, earnedTotal: 0, expiresAt: null }, previousCards: null }]) : null
  const row: MilestoneSummaryRow = { friendId, friendName, wallet: loaded.wallet, previousCards: loaded.previous }
  const cards = revocableCards(loaded.current, loaded.previous ?? [])

  const revoke = async (issuedCardId: string) => {
    setBusy(true); setError('')
    try {
      await visitStampMilestoneApi.revoke(cardId, friendId, accountId, request.current, issuedCardId)
      request.current = newRequestId()
      notifyToast('カードを失効させました。')
      setRevoking(false)
      setLoaded(await read().catch(() => null))
      onRevoked()
    } catch (caught) {
      const id = pendingOperationId(caught)
      if (id) { setRevoking(false); await watch(ownKey(id)) }
      else setError('カードを失効させられませんでした。もう一度お試しください。')
    } finally { setBusy(false) }
  }

  return <>
    <MilestoneSummaryTable rows={[row]} canManage={canManage && cards.length > 0} onRevoke={() => { setError(''); setRevoking(true) }} />
    {notices([row])}
    <MilestoneRevokeDialog open={revoking} friendName={friendName} currentIssuedCardId={loaded.wallet.issuedCardId ?? null} cards={cards} busy={busy} error={error || undefined}
      onCancel={() => setRevoking(false)} onRevoke={(id) => void revoke(id)} />
  </>
}
