'use client'

import type { ReactNode } from 'react'
import { ArrowLeftToLine, ArrowRightToLine } from 'lucide-react'
import './inbox-panel-grip-tokens.css'
import styles from './inbox-panel-grip.module.css'

/**
 * 会話の右端に付く縦のつまみ。お客さまの情報（右の欄）を開け閉めする。
 * 吹き出しの欄の後ろに置くと、欄の右に自分の幅の余白を取り、吹き出しとスクロールの棒に重ならない。
 * 名前の吹き出しは共通の NameTipHost が aria-label から出す。
 */
export default function InboxPanelGrip({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? 'お客さまの情報を閉じる' : 'お客さまの情報を開く'
  const Icon = open ? ArrowRightToLine : ArrowLeftToLine
  return (
    <button type="button" className={styles.grip} data-inbox-v6="customer-info-toggle" data-panel-grip="" aria-label={label} aria-expanded={open} onClick={onToggle}>
      <Icon aria-hidden="true" />
    </button>
  )
}

/** つまみを置く場所（会話の吹き出しの欄とつまみを包む）。つまみはこの上端からの高さに留まる。 */
export function InboxGripArea({ children }: { children: ReactNode }) {
  return <div className={styles.area}>{children}</div>
}
