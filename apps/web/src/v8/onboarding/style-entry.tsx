'use client'

import { useEffect, useState } from 'react'
import type { AccountStyle } from '@line-crm/shared'
import ListState from '@/components/shared/list-state'
import Button from '@/components/shared/button'
import { RowStatusActions } from '@/components/shared/row-actions'
import StatusBadge from '@/components/shared/status-badge'
import { useAccount } from '@/contexts/account-context'
import { styleApi } from '@/lib/api/helpers/styles'
import { STYLE_CHOICES, styleLabel } from './model'
import styles from './style-entry.module.css'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { lockUnless } from '@/components/shared/permission-lock'
import { ACCOUNT_STYLE_UPDATED } from '@/hooks/use-account-style'

/*
 * スタイルを変える入口（ (1)・設定 › アカウント）。今のアカウントのスタイルを出し、
 * ［スタイルを変更する］でダッシュボードのスタイル選びの窓（xxpM9）を開く。変えられるのはオーナー・管理者だけ。閲覧の代理ログインは変更しない。
 * スタイルが読めないときは失敗と再読込を出し、分からない値を「標準」と言わない。
 */
/** 窓を開く入口の行き先。閉じた後は開いた場所へ戻る。 */
export const STYLE_CHANGE_HREF = { accounts: '/?setup=0&setupReturn=accounts', dashboard: '/?setup=0&setupReturn=dashboard' } as const

type EntryStyle = { style: AccountStyle; selected: boolean }

/* 分からない値・形の崩れた応答は null にし、「標準」と言わない。 */
function entryStyleOf(data: unknown): EntryStyle | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const { style, styleSelected } = data as { style?: unknown; styleSelected?: unknown }
  const known = STYLE_CHOICES.some((choice) => choice.value === style)
  if (typeof styleSelected !== 'boolean' || (styleSelected && !known)) return null
  return { style: style as AccountStyle, selected: styleSelected }
}

/* 設定の入口が出すスタイル。窓で保存したら合図を受けて読み直す。 */
function useEntryStyle() {
  const { selectedAccountId } = useAccount()
  const [style, setStyle] = useState<(EntryStyle & { accountId: string }) | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    setStyle(null); setError(null)
    if (!selectedAccountId) return
    let cancelled = false
    void styleApi.get(selectedAccountId).then((res) => {
      const entry = entryStyleOf(res?.success ? res.data : null)
      if (!entry) throw new Error('スタイルを読み込めませんでした')
      if (!cancelled) setStyle({ accountId: selectedAccountId, ...entry })
    }).catch((error: unknown) => { if (!cancelled) setError(error) })
    return () => { cancelled = true }
  }, [selectedAccountId, tick])
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ accountId: string }>).detail?.accountId === selectedAccountId) setTick((n) => n + 1)
    }
    window.addEventListener(ACCOUNT_STYLE_UPDATED, changed)
    return () => window.removeEventListener(ACCOUNT_STYLE_UPDATED, changed)
  }, [selectedAccountId])
  return { style: style && style.accountId === selectedAccountId ? style : null, error, retry: () => setTick((n) => n + 1) }
}

/*
 * 見出しの行に置く短い入口「使い方：飲食店　スタイルを変更する」。はじめの設定のポップアップと、はじめにやることのカードで使う。
 * スタイルはダッシュボードが読んだ使い方の設定を受け取り、同じ値を二度読まない。
 * 押した先・役割の制限・読めない時の扱いは設定の入口と同じ。閉じた後はダッシュボードへ戻る。
 */
export function StyleChangeInline({ state, error, onRetry }: { state: unknown; error?: unknown; onRetry: () => void }) {
  const role = useStaffRole()
  const permissionReason = usePermissionLockReason(canManageRole(role), 'manager')
  const lockedReason = permissionReason ?? (role !== null && !canManageRole(role) ? lockUnless(false, 'manager') : undefined)
  const entry = entryStyleOf(state)
  if (error || (state && !entry)) {
    return (
      <span className={styles.inline} role="status" data-style-change-entry="error">
        <span className={styles.inlineState}><span className={styles.inlineLabel}>使い方：</span>確認できませんでした</span>
        <Button variant="text" size="inline" aria-label="使い方を読み直す" onClick={onRetry}>読み直す</Button>
      </span>
    )
  }
  if (!entry) return null
  return (
    <span className={styles.inline} data-style-change-entry="ready">
      <span className={styles.inlineState}><span className={styles.inlineLabel}>使い方：</span>{entry.selected ? styleLabel(entry.style) : 'まだ選んでいません'}</span>
      <Button variant="text" size="inline" lockedReason={lockedReason} {...(role === null ? { disabled: true } : { href: STYLE_CHANGE_HREF.dashboard })}>スタイルを変更する</Button>
    </span>
  )
}

export default function StyleEntry() {
  const role = useStaffRole()
  const lockedReason = usePermissionLockReason(canManageRole(role), 'manager')
  const { selectedAccountId, selectedAccount } = useAccount()
  const { style, error, retry } = useEntryStyle()
  if (error) return <ListState kind="error" title="使い方のスタイルを確認できませんでした" error={error} onRetry={retry} />
  if (!style || !selectedAccountId) return null
  return (
    <section className={styles.row} aria-label="使い方のスタイル">
      <span className={styles.text}>
        <span className={styles.title}>{`使い方のスタイル（${selectedAccount?.name ?? 'このアカウント'}）`}</span>
        <span className={styles.note}>ダッシュボード・はじめの質問・初期セットが、このスタイルに合わせて変わります。</span>
      </span>
      <RowStatusActions status={<StatusBadge tone={style.selected ? 'info' : 'neutral'} dot>{style.selected ? styleLabel(style.style) : 'まだ選んでいません'}</StatusBadge>}>
        <Button presentation="row-action" lockedReason={lockedReason} {...(role === null ? { disabled: true } : { href: STYLE_CHANGE_HREF.accounts })}>スタイルを変更する</Button>
      </RowStatusActions>
    </section>
  )
}
