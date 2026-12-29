'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type AffiliateApprovalNotice, type AffiliateUnsyncedReward, type AffiliateUnsyncedRewards } from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { describeApiFailure, isApiErrorInstance, japaneseDetailOf } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import ListPagination from '@/components/shared/list-pagination'
import { DEFAULT_PAGE_SIZE } from '@/components/shared/page-size-options'
import { FieldError } from '@/components/shared/form-controls'
import { notifyToast } from '@/components/shared/toast'
import { formatNumber } from '@/lib/format'
import { formatDate, formatYen } from './display'
import { usePaymentLockedReason } from './settled-payments'
import { isUncertainFailure } from './uncertain-failure'
import { SentenceLines } from './unconfirmed-bulk'
import styles from './affiliate-drawer.module.css'

/** お金の口はオーナーと管理者だけ。ほかの人は、権限の鍵を全部持っていてもサーバーが断る。 */
function useRetryLockedReason(readonly: boolean): string | null {
  const reason = usePaymentLockedReason()
  return reason ?? (readonly ? '成果承認の権限が必要です' : null)
}

const KIND_TEXT = { reversal: '取り消しの反映待ち', approval: '承認の反映待ち', refused: 'LINEの知らせをまだ送れていません', unknown: 'LINEの知らせが届いたか分かりません' } as const
/** 届いたか分からない知らせの確かめ方。二重に届かないよう、ここからは送り直さない。 */
const UNKNOWN_HOW_TO_CHECK = '届いたか分からない知らせは、紹介者に届いたかを直接聞いて確かめてください。'
/** サーバーが1ページに返す件数。 */
type Row = AffiliateUnsyncedReward | AffiliateApprovalNotice
const isNotice = (item: Row): item is AffiliateApprovalNotice => item.kind === 'refused' || item.kind === 'unknown'
const placeText = (item: Row) =>
  item.friendName ?? (item.place === 'other' ? '別の店の成果' : item.place === 'none' ? '成果地点なし' : null)
const nameOf = (item: Row) => item.affiliateName ?? '紹介者が外れた成果'
const titleOf = (item: Row) => item.amount === null ? nameOf(item) : `${nameOf(item)}・${formatYen(item.amount)}`

/**
 * 締めを止めている成果と、LINEの知らせだけが済んでいない成果を並べ、1件ずつ残りの処理をやり直す。判断は変えない。
 * 届いたか分からない知らせは、二重に届かないよう送り直させず、確かめるよう伝える。
 * fallback は、一覧を読めなかった時に出す直し方。onChanged は、記録が動いたかもしれない時に呼ぶ。
 */
export function UnsyncedRewards({ accountId, readonly = false, show = 'all', refreshKey, fallback, onChanged }: {
  accountId: string
  readonly?: boolean
  /** rewards は締めを止めている成果だけ、notices は知らせだけを出す。 */
  show?: 'all' | 'rewards' | 'notices'
  /** 後ろの見込みを読むたびに変わる値。変わるたびに一覧も読む。 */
  refreshKey?: unknown
  fallback: readonly string[]
  onChanged: () => void
}) {
  const lockedReason = useRetryLockedReason(readonly)
  const [list, setList] = useState<AffiliateUnsyncedRewards | null>(null)
  const [failed, setFailed] = useState(false)
  /* 開いているページ。押せない成果や送り直せない知らせが続いても、次の20件へ進める。 */
  const [pages, setPages] = useState({ rewards: 1, notices: 1 })
  const [target, setTarget] = useState<Row | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const sending = useRef(false)
  /* 最後に始めた読み取りだけを出す。画面を離れた後の返事は使わない。 */
  const reading = useRef(0)

  const read = useCallback(async () => {
    const turn = ++reading.current
    try {
      invalidateApiReads('/api/affiliate-settlements')
      const response = await api.affiliates.unsyncedRewards(accountId, pages.rewards, pages.notices)
      if (reading.current !== turn) return
      if (!response.success || !Array.isArray(response.data?.items)) throw new Error('unsynced rewards unavailable')
      setList(response.data)
      setFailed(false)
    } catch {
      if (reading.current !== turn) return
      setList(null)
      setFailed(true)
    }
  }, [accountId, pages])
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
      if (isApiErrorInstance(cause) && (cause.code === 'REWARD_FOLLOWUP_LEFT' || cause.code?.startsWith('REWARD_NOTICE_'))) notifyToast(japaneseDetailOf(cause) || '残りの処理が、まだ全部は終わっていません。一覧を読み直して、残っている物を確かめてください。', { tone: 'error' })
      else setMessage(isUncertainFailure(cause)
        ? '残りの処理が終わったか、確認できませんでした。一覧に残っていれば、もう一度押せます。済んだ知らせとマイルは二度動きません。'
        : (isApiErrorInstance(cause) && [404, 409, 422].includes(cause.status) && japaneseDetailOf(cause)) || describeApiFailure(cause, '残りの処理'))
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

  const notices = show === 'rewards' ? [] : list?.notices?.items ?? []
  const row = (item: Row) => {
    const sub = [formatDate(item.occurredAt), KIND_TEXT[item.kind], placeText(item)].filter(Boolean).join('・')
    return (
      <div key={item.eventId} role="listitem" className={styles.listRow}>
        <span className={styles.listText}>
          <span className={styles.listName} title={nameOf(item)}>{titleOf(item)}</span>
          <span className={styles.listSub} title={sub}>{sub}</span>
        </span>
        {item.kind === 'unknown' ? <span className={styles.listSub}>届いたか確かめてください</span>
          : isNotice(item) || item.fixable ? (
            <Button type="button" lockedReason={lockedReason} disabled={busy} aria-label={`${nameOf(item)}（${sub}）の残りの処理をやり直す`} onClick={() => setTarget(item)}>残りの処理をやり直す</Button>
          ) : <span className={styles.listSub}>運営へお問い合わせください</span>}
      </div>
    )
  }
  const about = target ? [titleOf(target), `${formatDate(target.occurredAt)}の成果${isNotice(target) ? '' : `・${KIND_TEXT[target.kind]}`}`] : []
  return (
    <div className={styles.unsynced}>
      {failed ? <>
        <p className="text-callout"><SentenceLines sentences={[show === 'notices' ? '知らせの一覧を読めませんでした。' : '止めている成果の一覧を読めませんでした。', ...fallback]} /></p>
        <Button type="button" onClick={() => { setFailed(false); void read() }}>一覧を読み直す</Button>
      </> : !list ? <p className="text-callout">{show === 'notices' ? '知らせの一覧を読んでいます。' : '止めている成果を読んでいます。'}</p> : show === 'notices' ? null : list.count === 0 ? (
        <p className="text-callout">反映は終わりました。もう一度、期間を締められます。</p>
      ) : <>
        <div className={styles.list} role="list" aria-label="反映が終わっていない成果">
          {list.items.map(row)}
        </div>
        <ListPagination ariaLabel="反映が終わっていない成果のページ送り" total={list.count} page={list.page ?? 1} pageSize={DEFAULT_PAGE_SIZE} disabled={busy} onPageChange={(rewards) => setPages((now) => ({ ...now, rewards }))} />
        {list.unfixableCount > 0
          ? <p className="text-callout">{`${formatNumber(list.unfixableCount)} 件は、紹介者が外れているため、この画面からは直せません。運営へお問い合わせください。`}</p>
          : <p className="text-callout">全部終わると締められます。</p>}
      </>}
      {notices.length > 0 ? <>
        {show === 'all' ? <p className="text-callout">下の知らせは、締めを止めません。</p> : null}
        {notices.some((item) => item.kind === 'unknown') ? <p className="text-callout">{UNKNOWN_HOW_TO_CHECK}</p> : null}
        <div className={styles.list} role="list" aria-label="LINEの知らせが済んでいない成果">{notices.map(row)}</div>
        <ListPagination ariaLabel="LINEの知らせのページ送り" total={list?.notices?.count ?? 0} page={list?.notices?.page ?? 1} pageSize={DEFAULT_PAGE_SIZE} disabled={busy} onPageChange={(notices) => setPages((now) => ({ ...now, notices }))} />
      </> : null}
      <FieldError tone="neutral">{message}</FieldError>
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
        <p className="text-callout"><SentenceLines sentences={[...about, ...(target && isNotice(target) ? ['LINEの知らせだけを、もう一度送ります。'] : ['まだ送っていない知らせとマイルも、', 'ここで1回だけ済ませます。'])]} /></p>
      </ConfirmDialog>
    </div>
  )
}
