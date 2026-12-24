'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type AffiliateUnsyncedReward, type AffiliateUnsyncedRewards } from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { describeApiFailure, isApiErrorInstance } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { notifyToast } from '@/components/shared/toast'
import { formatNumber } from '@/lib/format'
import { canAdministerRole, effectiveStaffRole, useStaffIdentity } from '@/lib/staff-role'
import { formatDate, formatYen } from './display'
import { PAYMENT_ROLE_PENDING } from './settled-payments'
import { isUncertainFailure } from './uncertain-failure'
import { SentenceLines } from './unconfirmed-bulk'
import styles from './affiliate-drawer.module.css'

/** やり直すには、期間を締める権限と、成果を承認する権限の両方が要る。 */
function useRetryLockedReason(readonly: boolean): string | null {
  const identity = useStaffIdentity()
  const role = effectiveStaffRole(identity)
  if (role === null) return PAYMENT_ROLE_PENDING
  const keys = identity?.permissionKeys ?? []
  if (readonly || role === 'viewer') return '成果承認の権限が必要です'
  if (canAdministerRole(role)) return null
  if (!keys.includes('/conversions') || !keys.includes('conversion.approval.edit')) return '成果承認の権限が必要です'
  return keys.includes('affiliate.settlement.close') ? null : '期間を締める権限が必要です'
}

const KIND_TEXT = { reversal: '取り消しの反映待ち', approval: '承認の反映待ち' } as const
const placeText = (item: AffiliateUnsyncedReward) =>
  item.friendName ?? (item.place === 'other' ? '別の店の成果' : item.place === 'none' ? '成果地点なし' : null)
const nameOf = (item: AffiliateUnsyncedReward) => item.affiliateName ?? '紹介者が外れた成果'

/**
 * 締めを止めている成果を並べ、1件ずつ残りの処理をやり直す。判断は変えない。
 * fallback は、一覧を読めなかった時に出す直し方。onChanged は、記録が動いたかもしれない時に呼ぶ。
 */
export function UnsyncedRewards({ accountId, readonly = false, refreshKey, fallback, onChanged }: {
  accountId: string
  readonly?: boolean
  /** 後ろの見込みを読み直した時に変わる値。変わったら一覧も読み直す。 */
  refreshKey?: unknown
  fallback: readonly string[]
  onChanged: () => void
}) {
  const lockedReason = useRetryLockedReason(readonly)
  const [list, setList] = useState<AffiliateUnsyncedRewards | null>(null)
  const [failed, setFailed] = useState(false)
  const [target, setTarget] = useState<AffiliateUnsyncedReward | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const sending = useRef(false)
  /* 最後に始めた読み取りだけを出す。画面を離れた後の返事は使わない。 */
  const reading = useRef(0)

  const read = useCallback(async () => {
    const turn = ++reading.current
    try {
      invalidateApiReads('/api/affiliate-settlements')
      const response = await api.affiliates.unsyncedRewards(accountId)
      if (reading.current !== turn) return
      if (!response.success || !Array.isArray(response.data?.items)) throw new Error('unsynced rewards unavailable')
      setList(response.data)
      setFailed(false)
    } catch {
      if (reading.current !== turn) return
      setList(null)
      setFailed(true)
    }
  }, [accountId])
  useEffect(() => {
    void read()
    return () => { reading.current += 1 }
  }, [read, refreshKey])

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const retry = async () => {
    if (!target || lockedReason || sending.current) return
    sending.current = true
    setBusy(true)
    setMessage('')
    try {
      const response = await api.affiliates.retryUnsyncedReward(accountId, target.eventId)
      if (!mounted.current) return
      if (!response.success) throw new Error(response.error)
      notifyToast(`${nameOf(target)} の残りの処理が終わりました。`)
    } catch (cause) {
      if (!mounted.current) return
      /* 記録は直って一覧から消えるので、この知らせは一覧の外に残す。 */
      if (isApiErrorInstance(cause) && cause.code === 'REWARD_FOLLOWUP_LEFT') notifyToast(cause.message, { tone: 'error' })
      else setMessage(isUncertainFailure(cause)
        ? '残りの処理が終わったか、確認できませんでした。一覧に残っていれば、もう一度押せます。済んだ知らせとマイルは二度動きません。'
        : isApiErrorInstance(cause) && [404, 409, 422].includes(cause.status) && cause.message ? cause.message : describeApiFailure(cause, '残りの処理'))
    } finally {
      sending.current = false
      if (mounted.current) {
        setBusy(false)
        setTarget(null)
        void read()
        onChanged()
      }
    }
  }

  const rest = list ? list.count - list.items.length : 0
  const about = target ? [`${nameOf(target)}・${formatYen(target.amount)}`, `${formatDate(target.occurredAt)}の成果・${KIND_TEXT[target.kind]}`] : []
  return (
    <div className={styles.unsynced}>
      {failed ? <>
        <p><SentenceLines sentences={['止めている成果の一覧を読めませんでした。', ...fallback]} /></p>
        <Button type="button" onClick={() => { setFailed(false); void read() }}>一覧を読み直す</Button>
      </> : !list ? <p>止めている成果を読んでいます。</p> : list.count === 0 ? (
        <p>反映は終わりました。もう一度、期間を締められます。</p>
      ) : <>
        <div className={styles.list} role="list" aria-label="反映が終わっていない成果">
          {list.items.map((item) => {
            const sub = [formatDate(item.occurredAt), KIND_TEXT[item.kind], placeText(item)].filter(Boolean).join('・')
            return (
              <div key={item.eventId} role="listitem" className={styles.listRow}>
                <span className={styles.listText}>
                  <span className={styles.listName} title={nameOf(item)}>{`${nameOf(item)}・${formatYen(item.amount)}`}</span>
                  <span className={styles.listSub} title={sub}>{sub}</span>
                </span>
                {item.fixable ? (
                  <Button type="button" lockedReason={lockedReason} disabled={busy} aria-label={`${nameOf(item)}（${sub}）の残りの処理をやり直す`} onClick={() => setTarget(item)}>残りの処理をやり直す</Button>
                ) : <span className={styles.listSub}>運営へお問い合わせください</span>}
              </div>
            )
          })}
        </div>
        {rest > 0 ? <p>{`ほか ${formatNumber(rest)} 件は、上の成果が終わると出ます。`}</p> : null}
        {list.unfixableCount > 0
          ? <p>{`${formatNumber(list.unfixableCount)} 件は、紹介者が外れているため、この画面からは直せません。運営へお問い合わせください。`}</p>
          : <p>全部終わると締められます。</p>}
      </>}
      {message ? <p role="alert">{message}</p> : null}
      <ConfirmDialog
        open={target !== null}
        title="残りの処理をやり直しますか？"
        description="認めた・認めなかったの判断は変えません。"
        confirmLabel="やり直す"
        confirmLockedReason={lockedReason ?? undefined}
        busy={busy}
        onConfirm={() => { void retry() }}
        onCancel={() => { if (!busy) setTarget(null) }}
      >
        <p><SentenceLines sentences={[...about, 'まだ送っていない知らせとマイルも、', 'ここで1回だけ済ませます。']} /></p>
      </ConfirmDialog>
    </div>
  )
}
