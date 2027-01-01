'use client'

import { friendHonorific as withHonorific } from './display'
import { useEffect, useRef, useState } from 'react'
import type { VisitStampCurrentTier } from '@line-crm/shared'
import { VISIT_STAMP_TIER_LABELS } from '@line-crm/shared'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { notifyToast } from '@/components/shared/toast'
import { visitStampsApi } from '@/lib/visit-stamps-api'
import styles from './visit-stamps.module.css'

/** 形の違う返事は出さない（画面を落とさない）。 */
const isCurrent = (value: unknown): value is VisitStampCurrentTier => !!value && typeof value === 'object'
  && typeof (value as VisitStampCurrentTier).cardId === 'string' && Number.isFinite((value as VisitStampCurrentTier).balance)

const newRequestId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`)

/** 「今のカード：シルバー・3 / 10 個」。種類を使わないカードは種類を出さない。 */
export function currentCardText(current: VisitStampCurrentTier): string {
  const tier = current.tier ? `${VISIT_STAMP_TIER_LABELS[current.tier]}・` : ''
  return `今のカード：${tier}${current.balance}${current.slots ? ` / ${current.slots}` : ''} 個`
}

/*
 * 店で手入力で友だちを選んだときの「今のカード」と［カードを失効させる］（A22・管理者だけ）。
 * 失効は残りのスタンプを0にし、まだ使っていない特典を取り消す。元に戻せないので確かめてから行う。
 */
export function CurrentCard({ cardId, accountId, friendId, friendName, canManage, reloadKey, onRevoked }: {
  cardId: string; accountId: string; friendId: string; friendName: string; canManage: boolean; reloadKey: number; onRevoked: () => void
}) {
  const [current, setCurrent] = useState<VisitStampCurrentTier | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(newRequestId())
  useEffect(() => {
    let live = true
    setCurrent(null)
    void visitStampsApi.current(cardId, accountId, friendId).then(res => { if (live) setCurrent(isCurrent(res?.data) ? res.data : null) }).catch(() => { if (live) setCurrent(null) })
    return () => { live = false }
  }, [cardId, accountId, friendId, reloadKey])
  if (!current) return null
  const tier = current.tier ? VISIT_STAMP_TIER_LABELS[current.tier] : ''
  const revoke = async () => {
    setBusy(true); setError('')
    try {
      await visitStampsApi.revoke(current.cardId, friendId, accountId, request.current)
      request.current = newRequestId()
      notifyToast('カードを失効させました。')
      setConfirming(false)
      const res = await visitStampsApi.current(cardId, accountId, friendId)
      setCurrent(isCurrent(res?.data) ? res.data : null)
      onRevoked()
    } catch {
      setError('カードを失効させられませんでした。もう一度お試しください。')
    } finally { setBusy(false) }
  }
  return (
    <div className={styles.currentCard}>
      <span>{currentCardText(current)}</span>
      {canManage && current.hasWallet && current.balance > 0 ? <Button variant="text" textTone="danger" size="compact" onClick={() => { setError(''); setConfirming(true) }}>カードを失効させる</Button> : null}
      <ConfirmDialog open={confirming} destructive title="カードを失効させますか？"
        description={`${(withHonorific(friendName) || 'お名前未登録')}の${tier ? `${tier}の` : ''}カード（${current.balance} 個）を失効させます。押したスタンプと、まだ使っていない特典は消えます。元に戻せません。`}
        confirmLabel="失効させる" busy={busy} busyLabel="処理中…" error={error || undefined}
        onCancel={() => { if (!busy) setConfirming(false) }} onConfirm={() => void revoke()} />
    </div>
  )
}
