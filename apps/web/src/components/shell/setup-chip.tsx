'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useSharedGuide } from '@/v8/onboarding/public/guide-shared/index'
import { markSetupChipReopenPending, requestSetupChipReopen } from '@/v8/onboarding/public/setup-chip/index'
import styles from './setup-chip.module.css'

/*
  上の帯の「開店準備 N/M」の札（全画面で同じ動き）。
  承認済み Pen 枠 02 (C5i3rw) の札 IJocF は薄い主色の丸い地、文字 XzDt5 は主色の太字。
  - ガイドの案内中：押せない札（いまの手順は重ね表示が案内する）
  - ガイドの一時停止中：押すとガイドを同じ手順から再開する
  - それ以外：押すと開店準備のポップアップを開き直す。
    ダッシュボード以外では、ダッシュボードへ移ってから開き直す
*/

export function SetupChip() {
  const shared = useSharedGuide()
  const pathname = usePathname()
  const summary = shared?.summary
  const guide = shared?.guide
  const accountId = shared?.setup?.accountId ?? null
  if (!summary || shared?.dismissed !== false || summary.total === 0 || summary.done >= summary.total) return null
  const count = `開店準備 ${summary.done}/${summary.total}`
  if (guide?.phase === 'active') return <span className={styles.chip} data-setup-chip="active">{count}</span>
  const paused = guide?.phase === 'paused'
  if (paused) {
    return <button type="button" className={styles.chip} onClick={guide.resume} data-setup-chip="open" aria-label={`${count}。ガイドを再開する`}>{count}</button>
  }
  /* ダッシュボードではその場で開き直し、ほかの画面では印を残してダッシュボードへ移る。 */
  return (
    <Link
      href="/"
      className={styles.chip}
      onClick={(event) => {
        if (pathname === '/') { event.preventDefault(); requestSetupChipReopen(accountId); return }
        if (accountId) markSetupChipReopenPending(accountId)
      }}
      data-setup-chip="open"
      aria-label={`${count}。開店準備を開く`}
    >
      {count}
    </Link>
  )
}
