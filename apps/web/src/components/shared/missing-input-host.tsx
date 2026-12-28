'use client'

import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import styles from './button.module.css'

/** 入力不足の押せる保存が押された知らせ（同じ画面のほかの押せる保存の1行を消す）。 */
export const MISSING_INPUT_PRESSED = 'shared-button:missing-input-pressed'

/** 入力不足の1行の頭の言葉。押したボタンが保存でない窓だけ、missingInput.prefix で別の言葉を渡す。 */
export const MISSING_INPUT_DEFAULT_PREFIX = '保存できません。'

/** 入力不足の1行（画面に出す文と読み上げの文は同じ）。 */
export function missingInputLine(reason: string, prefix?: string | null): string {
  return `${prefix || MISSING_INPUT_DEFAULT_PREFIX}${reason}`
}

export type MissingInputEntry = {
  sourceId: string
  lineId: string
  reason: string
  prefix?: string
}

export type MissingInputHost = {
  entry: MissingInputEntry | null
  show: (entry: MissingInputEntry) => void
  sync: (sourceId: string, lineId: string, reason: string | null, prefix?: string) => void
  clear: (sourceId: string) => void
}

const MissingInputHostContext = createContext<MissingInputHost | null>(null)

export function useMissingInputHostContext(): MissingInputHost | null {
  return useContext(MissingInputHostContext)
}

/** ページの頭（副操作を文字ボタンにする領域）の内側かどうかを伝える。 */
export const HeadingSecondaryVariantContext = createContext(false)

export function useHeadingSecondaryVariant(): boolean {
  return useContext(HeadingSecondaryVariantContext)
}

/** 窓のフッターやページの操作帯で、入力不足の1行を全幅の共通段へ出す受け口。 */
export function useMissingInputHost(): MissingInputHost {
  const [entry, setEntry] = useState<MissingInputEntry | null>(null)
  const hostId = useId()

  const show = useCallback((next: MissingInputEntry) => {
    window.dispatchEvent(new CustomEvent(MISSING_INPUT_PRESSED, { detail: `${hostId}:${next.sourceId}` }))
    setEntry(next)
  }, [hostId])

  const sync = useCallback((sourceId: string, lineId: string, reason: string | null, prefix?: string) => {
    setEntry((current) => {
      if (!current || current.sourceId !== sourceId) return current
      if (!reason) return null
      if (current.reason === reason && current.lineId === lineId && current.prefix === prefix) return current
      return { sourceId, lineId, reason, prefix }
    })
  }, [])

  const clear = useCallback((sourceId: string) => {
    setEntry((current) => (current && current.sourceId === sourceId ? null : current))
  }, [])

  useEffect(() => {
    const onPressedElsewhere = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail
      setEntry((current) => {
        if (!current) return null
        return detail === `${hostId}:${current.sourceId}` ? current : null
      })
    }
    window.addEventListener(MISSING_INPUT_PRESSED, onPressedElsewhere)
    return () => window.removeEventListener(MISSING_INPUT_PRESSED, onPressedElsewhere)
  }, [hostId])

  return useMemo(() => ({ entry, show, sync, clear }), [entry, show, sync, clear])
}

export function MissingInputHostProvider({ host, children }: { host: MissingInputHost; children: ReactNode }) {
  return <MissingInputHostContext.Provider value={host}>{children}</MissingInputHostContext.Provider>
}

export function MissingInputScope({ active = true, inherit = false, children }: { active?: boolean; inherit?: boolean; children: ReactNode }) {
  const inherited = useContext(MissingInputHostContext)
  const own = useMissingInputHost()
  const clearOwn = own.clear
  const ownSourceId = own.entry?.sourceId
  useLayoutEffect(() => {
    if (!active && ownSourceId) clearOwn(ownSourceId)
  }, [active, clearOwn, ownSourceId])
  const value = !active ? null : inherit && inherited ? inherited : own
  return <MissingInputHostContext.Provider value={value}>{children}</MissingInputHostContext.Provider>
}

export function MissingInputHostReset({ children }: { children: ReactNode }) {
  return <MissingInputHostContext.Provider value={null}>{children}</MissingInputHostContext.Provider>
}

export function MissingInputHostLine({ host: providedHost, className }: { host?: MissingInputHost | null; className?: string }) {
  const contextHost = useContext(MissingInputHostContext)
  const host = providedHost ?? contextHost
  const entry = host?.entry
  if (!entry) return null
  return (
    <span
      id={entry.lineId}
      className={[styles.missingInput, className].filter(Boolean).join(' ')}
      role="alert"
      data-missing-input=""
    >
      {missingInputLine(entry.reason, entry.prefix)}
    </span>
  )
}
