'use client'
import type { ReactNode } from 'react'
import { withHonorific } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { RowMenu } from '@/components/shared/row-actions'
import StatusBadge from '@/components/shared/status-badge'
import { formatNumber } from '@/lib/format'
import type { SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import { useSeatWaitlistCancel } from './cancel-dialog'
import { seatWaitlistMenuItems } from './entry-menu'
import { ACTIVE_STATUSES, desiredTimeText, isActiveEntry, describeSeatWaitlistStatus, seatWaitlistHref, sortSeatWaitlist, SEAT_WAITLIST_NOTIFY_UNAVAILABLE } from './model'
import { useSeatWaitlist } from './use-seat-waitlist'
import styles from './seat-waitlist.module.css'

/** 「今日の確認」に並べる待ちの数。残りは［すべて見る］の一覧で見る。 */
export const TODAY_WAITLIST_ROWS = 3

export type SeatWaitlistToday = {
  /** 口を読んでいる（飲食店・書ける人・店が決まっている）。false の間は項目を今のまま（「—」）にする。 */
  active: boolean
  /** 待っている人（待っています＋知らせた）の数。読めるまで null。 */
  count: number | null
  /** 閉じた時の要約。読めるまで「—」、0人は「なし」。 */
  summary: { text: string; empty?: boolean }
  /** ［すべて見る］の行き先（同じ店のキャンセル待ちの一覧）。 */
  href: string
  /** 開いた時の中身。 */
  body: ReactNode
  /** 取り消しの確かめの窓。画面の末尾に置く。 */
  overlays: ReactNode
}

/**
 * ダッシュボードの右の列「今日の確認」の席のキャンセル待ち。
 * 待っている人（待っています・知らせた）を希望の早い順に3人まで、名前・人数・希望の時間・状態の札で並べる。
 * 待っています の行には［空きを知らせる］、どの行にも「…」（予約台帳でこの日を見る・予約にする・取り消す）。
 * 空きを知らせるは手で送る口がまだ無い（空きが出れば口が自動で案内する）ので、押せない形で理由を出す。
 * 予約にするは送る口がまだ無いので、押すと共通の準備中の窓（onPreparing）を開く。
 */
export function useSeatWaitlistToday({ accountId, storeId, storeName, enabled, onPreparing }: {
  accountId: string
  storeId: string
  storeName?: string
  /** 飲食店で、書ける役割（オーナー・管理者・スタッフ）が確かめられ、店が決まっている時だけ true。閲覧のみは口が断る。 */
  enabled: boolean
  onPreparing: (feature: string) => void
}): SeatWaitlistToday {
  const load = useSeatWaitlist(accountId, storeId, ACTIVE_STATUSES, enabled && Boolean(accountId && storeId))
  const cancel = useSeatWaitlistCancel({ accountId, storeId, storeName, scope: load.scope, reload: load.reload })
  const rows = load.rows ? sortSeatWaitlist(load.rows.filter(isActiveEntry)) : null
  const active = enabled && Boolean(accountId && storeId)
  const href = seatWaitlistHref(storeId)
  const first = rows?.[0]
  const summary = !rows ? { text: '—', empty: true }
    : first ? { text: `${formatNumber(rows.length)}人・${withHonorific(first.customer_name, 'さま')} ${desiredTimeText(first.starts_at)}` }
      : { text: 'なし', empty: true }
  const menuFor = (entry: SeatWaitlistEntry) => seatWaitlistMenuItems(entry, { onConvert: () => onPreparing('予約にする'), onCancel: cancel.open })

  const retry = (
    <Button variant="text" size="inline" widthReserve="idle" disabled={load.loading} busy={load.loading} onClick={() => load.reload()}>もう一度読み込む</Button>
  )
  let body: ReactNode
  if (!rows) {
    body = load.error
      ? <Notice tone="danger" density="compact" message="キャンセル待ちを読み込めませんでした。" action={retry} />
      : <p className={styles.todayNote}>キャンセル待ちを読み込んでいます。</p>
  } else {
    const shown = rows.slice(0, TODAY_WAITLIST_ROWS)
    const rest = rows.length - shown.length
    body = (
      <div className={styles.todayBody}>
        {rows.length === 0 ? <p className={styles.todayNote}>待っている人はいません</p> : (
          <ul className={styles.todayRows} aria-label="席のキャンセル待ち">
            {shown.map((entry) => {
              const name = withHonorific(entry.customer_name, 'さま')
              const badge = describeSeatWaitlistStatus(entry)
              const meta = `${formatNumber(entry.guest_count)}名・${desiredTimeText(entry.starts_at)}`
              return (
                <li key={entry.id} className={styles.todayRow} data-waitlist-id={entry.id}>
                  <div className={styles.todayRowHead}>
                    <span className={styles.todayName} title={name}>{name}</span>
                    <span className={styles.todayMeta} title={meta}>{meta}</span>
                    <span className={styles.todayMenu}><RowMenu appearance="box" size="row" label={`${name}の操作`} items={menuFor(entry)} /></span>
                  </div>
                  <div className={styles.todayRowFoot}>
                    <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                    {entry.status === 'waiting' ? <span className={styles.todayAction}><Button size="compact" lockedReason={SEAT_WAITLIST_NOTIFY_UNAVAILABLE}>空きを知らせる</Button></span> : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        {rest > 0 ? <p className={styles.todayNote}>{`ほか ${formatNumber(rest)} 人は一覧で見られます`}</p> : null}
        {load.error ? <Notice tone="danger" density="compact" message="最新のキャンセル待ちを読み込めませんでした。表示は前に読めた内容です。" action={retry} /> : null}
      </div>
    )
  }
  return { active, count: rows ? rows.length : null, summary, href, body, overlays: cancel.dialog }
}
