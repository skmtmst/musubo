'use client'

import { useEffect } from 'react'

/*
  上の帯の「はじめの設定 N/M」の札から、はじめの設定の初回ポップアップを開き直す合図
  （承認済み Pen 枠 02 (C5i3rw) の足の注記どおり）。

  札は全画面の帯にあり、ポップアップはダッシュボードにある。帯は画面の親なので値を上へ渡せず、
  左メニューの畳む合図と同じく窓の合図でつなぐ。ダッシュボード以外で押したときは、
  「開き直す」の印を残してダッシュボードへ移り、ポップアップが出たときに印を受け取って開く。
*/

export const SETUP_CHIP_REOPEN_EVENT = 'lh:v8:setup-chip-reopen'
const PENDING_KEY = 'lh:v8:setup-chip-reopen-pending'

type ReopenDetail = { accountId: string | null }

/** 札を押した。ダッシュボードにいれば、出ているポップアップがその場で開き直す（同じ店のときだけ）。 */
export function requestSetupChipReopen(accountId: string | null): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<ReopenDetail>(SETUP_CHIP_REOPEN_EVENT, { detail: { accountId } }))
}

/** ダッシュボードへ移ってから開き直すための印を、押した店の ID 付きで残す（同じタブの中だけ）。 */
export function markSetupChipReopenPending(accountId: string): void {
  try { window.sessionStorage.setItem(PENDING_KEY, accountId) } catch { /* 保存できない端末では、移った先で札をもう一度押す */ }
}

/**
 * 印を受け取る。店が決まる前（accountId が無い）は印を残して待つ。
 * 店が決まったら、押した店と同じなら消して開く・違えば消して開かない。
 */
export function consumeSetupChipReopenPending(accountId: string | null | undefined): boolean {
  if (!accountId) return false
  try {
    const pending = window.sessionStorage.getItem(PENDING_KEY)
    if (pending === null) return false
    window.sessionStorage.removeItem(PENDING_KEY)
    return pending === accountId
  } catch { return false }
}

/** ポップアップの側：札の合図（その場で押された・移る前に押された）を、今の店のものだけ受け取る。 */
export function useSetupChipReopen(accountId: string | null, onReopen: () => void): void {
  useEffect(() => {
    if (consumeSetupChipReopenPending(accountId)) onReopen()
  }, [accountId, onReopen])
  useEffect(() => {
    const handle = (event: Event) => {
      const target = (event as CustomEvent<ReopenDetail>).detail?.accountId ?? null
      if (accountId && target === accountId) onReopen()
    }
    window.addEventListener(SETUP_CHIP_REOPEN_EVENT, handle)
    return () => window.removeEventListener(SETUP_CHIP_REOPEN_EVENT, handle)
  }, [accountId, onReopen])
}
