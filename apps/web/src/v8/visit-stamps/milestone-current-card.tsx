'use client'
import { useEffect, useRef, useState } from 'react'
import type { VisitStampIssuedCard, VisitStampOperationStatus, VisitStampWallet } from '@line-crm/shared'
import { notifyToast } from '@/components/shared/toast'
import { visitStampMilestoneApi } from '@/lib/visit-stamps-api'
import { loadAllPreviousCards } from './milestone'
import { MilestoneRevokeDialog, revocableCards } from './milestone-dialogs'
import { MilestoneNotices, MilestoneSummaryTable, type MilestoneSummaryRow } from './milestone-summary'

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
 * 画面の操作が「受け付け中」で返ったときの操作。店・お客さま・カードと操作IDを1組で持ち、別の人には渡さない。
 * cardId は操作を受け付けた口の :id（旧特典の扱いは旧カードの版）。what は帯に出す「何の処理か」。
 */
export type HeldStampOperation = { operationId: string; cardId: string; accountId: string; friendId: string; friendName: string; what: string }

/** 選んでいる人に関係なく、受け付け中の操作を「誰の・何の処理か」と［続ける］で出す。終わったら onDone。 */
export function HeldOperationNotice({ held, onDone }: { held: HeldStampOperation; onDone: () => void }) {
  const [operation, setOperation] = useState<VisitStampOperationStatus | null>(null)
  const [resuming, setResuming] = useState<string | null>(null)
  const settle = (next: VisitStampOperationStatus | null) => { setOperation(next); if (next && next.status !== 'pending') onDone() }
  useEffect(() => {
    let live = true
    setOperation(null)
    void visitStampMilestoneApi.operation(held.cardId, held.accountId, held.friendId, held.operationId)
      .then((res) => { if (live) settle(res?.data ?? null) }).catch(() => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 持っている操作の組が変わったときだけ読む
  }, [held.cardId, held.accountId, held.friendId, held.operationId])
  const resume = async () => {
    setResuming(held.operationId)
    try { settle((await visitStampMilestoneApi.resume(held.cardId, held.accountId, held.friendId, held.operationId))?.data ?? null) } catch { /* 帯を残し、もう一度［続ける］で進める */ } finally { setResuming(null) }
  }
  if (!operation) return null
  return <MilestoneNotices rows={[{ friendId: held.friendId, friendName: held.friendName, wallet: { cardId: held.cardId, friendId: held.friendId, balance: 0, earnedTotal: 0, expiresAt: null }, previousCards: null }]}
    pending={[{ friendId: held.friendId, operation, what: held.what }]} resumingId={resuming} onResume={() => void resume()} />
}

export function MilestoneCurrentCard({ cardId, accountId, friendId, friendName, canManage, reloadKey, pendingFromAction, pendingWhat, onRevoked }: {
  cardId: string; accountId: string; friendId: string; friendName: string; canManage: boolean; reloadKey: number | string
  /** この人・この店の操作が「受け付け中」で返ったときの操作ID（別の人の操作IDは渡さない）。 */
  pendingFromAction?: string | null
  /** pendingFromAction が何の処理か（帯に出す）。 */
  pendingWhat?: string
  onRevoked: () => void
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [operation, setOperation] = useState<VisitStampOperationStatus | null>(null)
  const [resuming, setResuming] = useState<string | null>(null)
  const [revoking, setRevoking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(newRequestId())

  const watch = async (operationId: string) => {
    const res = await visitStampMilestoneApi.operation(cardId, accountId, friendId, operationId).catch(() => null)
    setOperation(res?.data ?? null)
  }

  const read = async (): Promise<Loaded | null> => {
    let res
    try { res = await visitStampMilestoneApi.wallet(cardId, accountId, friendId) } catch (error) {
      const id = pendingOperationId(error)
      if (id) await watch(id)
      throw error
    }
    const wallet = res?.data?.wallet
    if (!isWallet(wallet)) return null
    try {
      const all = await loadAllPreviousCards(async (cursor) => (await visitStampMilestoneApi.issues(cardId, accountId, friendId, cursor)).data)
      return { wallet, current: all.find((card) => card.issuedCardId === wallet.issuedCardId) ?? null, previous: all.filter((card) => card.issuedCardId !== wallet.issuedCardId) }
    } catch {
      return { wallet, current: null, previous: null }
    }
  }

  useEffect(() => {
    let live = true
    setLoaded(null)
    setOperation(null)
    void read().then((next) => { if (live) setLoaded(next) }).catch(() => { if (live) setLoaded(null) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 読む相手と再読み込みの合図だけで読み込む
  }, [cardId, accountId, friendId, reloadKey])

  useEffect(() => {
    if (pendingFromAction) void watch(pendingFromAction)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 断られた操作IDが変わったときだけ状態を読む
  }, [pendingFromAction])

  const resume = async (operationId: string) => {
    setResuming(operationId)
    try {
      const res = await visitStampMilestoneApi.resume(cardId, accountId, friendId, operationId)
      setOperation(res?.data ?? null)
      if (res?.data?.status !== 'pending') setLoaded(await read().catch(() => null))
    } catch (error) {
      const id = pendingOperationId(error)
      if (id) await watch(id)
    } finally { setResuming(null) }
  }
  const pending = operation ? [{ friendId, operation, what: operation.id === pendingFromAction ? pendingWhat : undefined }] : []
  const notices = (rows: readonly MilestoneSummaryRow[]) => <MilestoneNotices rows={rows} pending={pending} resumingId={resuming} onResume={(_, id) => void resume(id)} />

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
      if (id) { setRevoking(false); await watch(id) }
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
