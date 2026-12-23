'use client'

import { Fragment, createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import styles from './kpi-card.module.css'

type Snapshot = { scope: string; text: string | null }
type MotionScope = {
  scope: string | null
  firstScope: string | null
  values: Map<string, Snapshot>
  updates: boolean
  initialAllowed: boolean
  ready: boolean
}
const ValueMotion = createContext<MotionScope | null>(null)
/** 回る動き（--motion-kpi-roll の 500ms）が終わったはずの時間に少し足したもの。 */
const ROLL_FALLBACK_MS = 700

/** 初期の表・集計の読み込みが落ち着くまで、装飾のDOMを増やさない。 */
function useInitialContentReady() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let blocker: Element | null = null
    let watchedBlocker: Element | null = null
    let blockerSizes: ResizeObserver | null = null
    const hiddenSelector = '[hidden],[inert],[aria-hidden="true"]'
    const busySelector = '[aria-busy="true"], [data-list-state="loading"]'
    const visible = (element: Element) =>
      !element.closest(hiddenSelector)
      && element.getClientRects().length > 0
      && getComputedStyle(element).visibility !== 'hidden'
    const watchBlocker = (next: Element | null) => {
      blocker = next
      if (watchedBlocker === next) return
      if (watchedBlocker) blockerSizes?.unobserve?.(watchedBlocker)
      watchedBlocker = next
      if (next) blockerSizes?.observe(next)
    }
    const isReady = (checkBlockerVisibility = false) => {
      const main = document.querySelector('main')
      if (!main) return true
      if (
        blocker
        && blocker.isConnected
        && main.contains(blocker)
        && blocker.matches(busySelector)
        && !blocker.closest(hiddenSelector)
        && (!checkBlockerVisibility || visible(blocker))
      ) {
        return false
      }
      watchBlocker(null)
      const hasValue = Array.from(main.querySelectorAll('[data-kpi-number]')).some(
        element => /[0-9]/.test(element.textContent ?? '') && visible(element),
      )
      if (!hasValue) return false
      const activeBlocker = Array.from(main.querySelectorAll(busySelector)).find(visible) ?? null
      watchBlocker(activeBlocker)
      return activeBlocker === null
    }
    if (isReady()) {
      setReady(true)
      return
    }
    let disconnectAll = () => {}
    if (typeof ResizeObserver !== 'undefined') {
      blockerSizes = new ResizeObserver(() => {
        if (!blocker) return
        // 同じ読込要素を通知の中で再監視すると、初回通知が再発して循環する。
        if (!isReady(true)) return
        disconnectAll()
        setReady(true)
      })
      if (blocker) {
        watchedBlocker = blocker
        blockerSizes.observe(blocker)
      }
    }
    const observer = new MutationObserver((records) => {
      if (blocker && records.some((record) => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement
        return !target || target.contains(blocker)
      })) {
        watchBlocker(null)
      }
      const main = document.querySelector('main')
      if (main && !records.some((record) => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement
        if (!target) return true
        if (!main.contains(target) && !target.contains(main)) return false
        if (record.type === 'childList' && target.closest(hiddenSelector)) return false
        return true
      })) return
      if (!isReady()) return
      disconnectAll()
      setReady(true)
    })
    disconnectAll = () => {
      observer.disconnect()
      blockerSizes?.disconnect()
    }
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy', 'data-list-state', 'hidden', 'inert', 'aria-hidden', 'style', 'class'] })
    return disconnectAll
  }, [])
  return ready
}

/** アカウント・期間の識別子だけを受ける。読込中も外さず、同値の読み直しを覚えておく。 */
export function KpiValueMotionProvider({ scope, updates = true, children }: { scope: string | null; updates?: boolean; children: ReactNode }) {
  const parent = useContext(ValueMotion)
  const ready = useInitialContentReady()
  const [values] = useState(() => new Map<string, Snapshot>())
  const [session, setSession] = useState(() => ({ scope, revision: 0, firstScope: scope === null ? null : JSON.stringify([scope, 0]) }))
  if (session.scope !== scope) {
    const revision = session.revision + 1
    setSession({ scope, revision, firstScope: session.firstScope ?? (scope === null ? null : JSON.stringify([scope, revision])) })
  }
  // 元の期間へ戻った場合も「同じ期間の更新」と区別する。
  const currentScope = scope === null ? null : JSON.stringify([scope, session.revision])
  const initial = session.firstScope
  const initialAllowed = parent === null || (parent.initialAllowed && parent.scope !== null && parent.scope === parent.firstScope)
  const context = useMemo(() => ({ scope: currentScope, firstScope: initial, values, updates, initialAllowed, ready }), [currentScope, initial, values, updates, initialAllowed, ready])
  return <ValueMotion.Provider value={context}>{children}</ValueMotion.Provider>
}

/** 本当の文字は常にDOMに置き、描画後に読み上げ対象外の本当の桁1つだけを起こす。 */
/**
 * 日付の値（「1月16日」「2026年1月」）の年・月・日は、帯の単位と同じ小ささで描く。
 * 文字の並びはそのまま（読み上げ・コピーは「1月16日」）。時間・件数など日付でない値は分けない。
 */
const DATE_VALUE = /^\d{1,4}年(\d{1,2}月(\d{1,2}日)?)?$|^\d{1,2}月\d{1,2}日$/u
export function inlineUnitParts(text: string): ReactNode {
  if (!DATE_VALUE.test(text.trim())) return text
  return text.split(/(年|月|日)/u).filter(Boolean).map((part, index) =>
    /^(年|月|日)$/u.test(part)
      ? <span key={index} data-kpi-inline-unit className={styles.inlineUnit}>{part}</span>
      : <Fragment key={index}>{part}</Fragment>)
}

export function KpiRollingValue({ text, identity, loading }: { text: string; identity: string; loading: boolean }) {
  const context = useContext(ValueMotion)
  const [roll, setRoll] = useState<{ scope: string; text: string } | null>(null)
  const pending = useRef<string | null>(null)
  const scope = context?.scope
  const values = context?.values
  const firstScope = context?.firstScope
  const updates = context?.updates
  const initialAllowed = context?.initialAllowed
  const ready = context?.ready

  useEffect(() => {
    setRoll(null)
    if (scope == null || !values) return
    const previous = values.get(identity)
    const numeric = /[0-9]/.test(text)
    // 切替中に欠測になっても、新しい条件の値を初回と誤認しない。
    if (loading || !numeric) {
      if (previous && previous.scope !== scope) values.set(identity, { scope, text: null })
      return
    }
    values.set(identity, { scope, text })
    const next = JSON.stringify([scope, text])
    const shouldRoll = pending.current === next || (previous === undefined ? initialAllowed && scope === firstScope
      : updates && previous.scope === scope && previous.text !== null && previous.text !== text
    )
    pending.current = null
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!shouldRoll || !media || media.matches) return
    pending.current = next
    if (!ready) return

    let frame = 0
    let task = 0
    let cancelled = false
    // rAFの次のタスクへ渡し、画面の残りが描かれてから装飾用DOMを足す。
    const start = () => {
      frame = window.requestAnimationFrame(() => {
        task = window.setTimeout(() => {
          if (!cancelled && !media.matches) {
            pending.current = null
            setRoll({ scope, text })
          }
        }, 0)
      })
    }
    const stop = () => {
      cancelled = true
      window.cancelAnimationFrame(frame)
      window.clearTimeout(task)
      setRoll(null)
    }
    const change = () => { if (media.matches) stop() }
    media.addEventListener('change', change)
    if (document.readyState === 'complete') start()
    else window.addEventListener('load', start, { once: true })
    return () => {
      stop()
      window.removeEventListener('load', start)
      media.removeEventListener('change', change)
    }
  }, [scope, values, firstScope, updates, initialAllowed, ready, text, identity, loading])

  const active = !loading && roll?.scope === scope && roll?.text === text
  // 動きの終わりが届かない時（裏のタブ・動きを止める道具）も、決まった時間で装飾を外す。
  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => setRoll(null), ROLL_FALLBACK_MS)
    return () => window.clearTimeout(timer)
  }, [active])
  return <span className={`${styles.number} ${styles.rollingValue}`} data-kpi-value data-kpi-rolling={active || undefined}>
    <span data-kpi-number className={styles.actualValue}>{inlineUnitParts(text)}</span>
    {active ? <span aria-hidden="true" data-kpi-roll className={styles.rollingOverlay} onAnimationEnd={() => setRoll(null)}>
      {Array.from(text, (character, index) => /[0-9]/.test(character) ? (
        <span key={index} className={styles.digitWindow}>
          {/* 本当の桁1つだけを回す。別の数字や上下2段の断片は作らない。 */}
          <span className={styles.digitColumn}>{character}</span>
        </span>
      ) : <span key={index}>{character}</span>)}
    </span> : null}
  </span>
}
