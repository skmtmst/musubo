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

export function MilestoneCurrentCard({ cardId, accountId, friendId, friendName, canManage, reloadKey, pendingFromAction, onRevoked }: {
  cardId: string; accountId: string; friendId: string; friendName: string; canManage: boolean; reloadKey: number | string
  /** 手入力の押印などで「別の操作が進んでいる」と断られたときの操作ID。 */
  pendingFromAction?: string | null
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
  const pending = operation ? [{ friendId, operation }] : []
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
