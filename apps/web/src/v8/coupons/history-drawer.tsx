'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Avatar from '@/components/shared/avatar'
import Button from '@/components/shared/button'
import { withHonorific } from '@line-crm/shared'
import Pagination from '@/components/shared/pagination'
import Dialog from '@/components/shared/dialog'
import Drawer from '@/components/shared/drawer'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import TruncatedText from '@/components/shared/truncated-text'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { notifyToast } from '@/components/shared/toast'
import { api, type CouponRedemption } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import styles from './coupons.module.css'

/**
 * 使用の履歴（Pen クーポン独立_v01 1C-5）と、使用の取り消し（1C-6）。
 * 取り消しは記録を残し、回数を数えるときだけ除く。使ったときに付けたタグ・スコアは戻さない。
 */
export default function CouponHistoryDrawer({ coupon, canMutate, lockedReason, onClose, onChanged }: {
  coupon: { id: string; name: string } | null; canMutate: boolean; lockedReason?: string
  onClose: () => void; onChanged: () => void
}) {
  const [items, setItems] = useState<CouponRedemption[]>([])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [offset, setOffset] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [more, setMore] = useState(false)
  const [target, setTarget] = useState<CouponRedemption | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef(0)
  const couponId = coupon?.id ?? null
  const load = useCallback(async (offset: number) => {
    if (!couponId) return
    const ticket = ++generation.current
    if (offset === 0) setState('loading'); else setMore(true)
    try {
      const result = await api.coupons.redemptions(couponId, offset)
      if (ticket !== generation.current) return
      if (!result.success) throw new Error('unavailable')
      setItems(result.data.items)
      setOffset(offset)
      setNextOffset(result.data.nextOffset)
      setState('ready')
    } catch { if (ticket === generation.current && offset === 0) setState('error') }
    finally { if (ticket === generation.current) setMore(false) }
  }, [couponId])
  useEffect(() => { setItems([]); setNextOffset(null); setOffset(0); setTarget(null); setError(''); if (couponId) void load(0) }, [couponId, load])
  const revoke = async () => {
    if (!couponId || !target || busy) return
    setBusy(true); setError('')
    try {
      const result = await api.coupons.revoke(couponId, target.id)
      if (!result.success) throw new Error(result.error)
      notifyToast(result.data.expired ? '使用を取り消しました。期限が過ぎているため、このクーポンはもう使えません' : '使用を取り消しました')
      setTarget(null)
      onChanged()
      await load(0)
    } catch (reason) { setError(japaneseDetailOf(reason) || '取り消せませんでした。もう一度お試しください。') }
    finally { setBusy(false) }
  }
  return <>
    <Drawer open={coupon !== null} title="使用の履歴" description={coupon?.name} dirty={false} onClose={onClose}>
      {state === 'loading' ? <ListState kind="loading" /> : state === 'error' ? <ListState kind="error" title="使用の履歴を読み込めませんでした" onRetry={() => void load(0)} />
        : items.length === 0 ? <p className={styles.historyEmpty}>まだ使われていません</p> : <>
          <ul className={styles.history}>
            {items.map(item => <li key={item.id} className={styles.historyRow}>
              <Avatar name={item.friendName || '友だち'} src={item.pictureUrl ?? undefined} size={32} />
              <div className={styles.historyWho}>
                <Button variant="text" href={`/friends/detail?id=${encodeURIComponent(item.friendId)}`}><TruncatedText value={item.friendName || '名前を確認できません'} /></Button>
                <span className={styles.historyWhen}>{formatDateTime(item.usedAt)}</span>
              </div>
              {item.revokedAt ? <StatusBadge tone="neutral">取り消し済み</StatusBadge> : <>
                <StatusBadge tone="success">使用済み</StatusBadge>
                <Button size="compact" disabled={!canMutate} lockedReason={lockedReason} onClick={() => { if (canMutate) { setError(''); setTarget(item) } }}>取り消す</Button>
              </>}
            </li>)}
          </ul>
          {offset > 0 || nextOffset !== null ? <Pagination mode="cursor" ariaLabel="使用の履歴のページ送り" disabled={more} page={offset / 20 + 1}
            pageCount={offset / 20 + (nextOffset !== null ? 2 : 1)} onPageChange={next => void load((next - 1) * 20)} /> : null}
        </>}
    </Drawer>
    <Dialog open={target !== null} tone="destructive" title="この使用を取り消しますか？" confirmLabel="取り消す" cancelLabel="キャンセル"
      busy={busy} error={error} onCancel={() => { if (!busy) { setTarget(null); setError('') } }} onConfirm={() => void revoke()}>
      <p className={styles.dialogText}>{target?.friendName ? withHonorific(target.friendName) : 'この友だち'}のクーポンが「使える」に戻ります。</p>
      <Notice tone="warn">使ったときに付けたタグ・スコアは戻りません。期限が過ぎているクーポンは、取り消しても使えません。</Notice>
    </Dialog>
  </>
}
