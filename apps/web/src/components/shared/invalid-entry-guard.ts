'use client'

import { useEffect, useRef, type RefObject } from 'react'

/**
 * 読めない字が残っている欄があるうちは、同じ窓（窓の外ならページ）の保存を止める。
 *
 * 時刻の欄は、読めない字を打つと親へ値を渡さない。親は前の値を持ったままなので、
 * そのまま保存すると「見えている時刻」と「保存する時刻」がずれる。欄はここに登録し、
 * 共通の Button が保存の前に確かめる。呼ぶ画面ごとの検査は要らない。
 */
export type InvalidEntry = {
  /** 今の字が読めないか。使えない欄・閲覧のみは false。 */
  isInvalid: () => boolean
  /** 欄の下に理由を出し、欄へ移す。 */
  reveal: () => void
}

const entries = new Map<InvalidEntry, RefObject<HTMLElement | null>>()
const DIALOG = '[role="dialog"], [role="alertdialog"], dialog'

/** 押したボタンと同じ窓にある、読めない字が残った最初の欄。 */
export function findInvalidEntry(button: Element): InvalidEntry | null {
  const scope = button.closest(DIALOG)
  for (const [entry, ref] of entries) {
    if (ref.current && ref.current.closest(DIALOG) === scope && entry.isInvalid()) return entry
  }
  return null
}

export function useInvalidEntryGuard(ref: RefObject<HTMLElement | null>, entry: InvalidEntry) {
  const latest = useRef(entry)
  useEffect(() => { latest.current = entry })
  useEffect(() => {
    const registered: InvalidEntry = { isInvalid: () => latest.current.isInvalid(), reveal: () => latest.current.reveal() }
    entries.set(registered, ref)
    return () => { entries.delete(registered) }
  }, [ref])
}
