'use client'

import { createContext, useContext, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { HTMLAttributes } from 'react'
import { cancelMeasurement, scheduleMeasurement } from './dom-measurement-batch'
import { observeElementResize } from './element-resize-observer'
import TooltipBubble from './tooltip-bubble'
import styles from './truncated-text.module.css'

/** 全文を開く操作が別にある群では、同じ文字へのTab停止を重ねない。 */
export const TruncatedTextFocus = createContext(true)

/** URLの行き先を残して、間の階層だけを省略する。リンク先・コピーする値は変えない。 */
export function compactUrl(value: string): string {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return value
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length < 2 && !url.search && !url.hash) return value
    return `${url.protocol}//${url.host}/…/${parts.at(-1) ?? ''}`
  } catch { return value }
}

/** 一行の省略と全文の吹き出し。短い文字には余分なTab停止を作らない。 */
export default function TruncatedText({ value, fullText, url = false, className, tone, ...props }: Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'title'> & {
  value: string
  /** 吹き出し（title・読み上げ）に出す全文。表示する文字と違う補足を見せたいときだけ渡す（既定は value）。 */
  fullText?: string
  url?: boolean
  tone?: 'warning'
}) {
  const independentFocus = useContext(TruncatedTextFocus)
  const id = useId()
  const ref = useRef<HTMLSpanElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [clipped, setClipped] = useState(false)
  const [nested, setNested] = useState(false)
  const [position, setPosition] = useState<{ left: number; top: number; below: boolean } | null>(null)
  const shown = url ? compactUrl(value) : value
  /* 表示と違う全文（fullText）があるときは、省略していなくても吹き出しで見せる。渡さないときは今までどおり省略したときだけ。 */
  const hasExtra = fullText !== undefined && fullText !== value
  const clear = useCallback(() => { if (timer.current) clearTimeout(timer.current) }, [])
  const close = useCallback(() => { clear(); setPosition(null) }, [clear])
  const open = useCallback(() => {
    clear()
    const node = ref.current
    if (!node || (!hasExtra && shown === value && node.scrollWidth <= node.clientWidth)) return
    const rect = node.getBoundingClientRect()
    const css = getComputedStyle(document.documentElement)
    const edge = Number.parseFloat(css.getPropertyValue('--polish-space-row')) || 8
    const width = Number.parseFloat(css.getPropertyValue('--polish-tooltip-width')) || 288
    const gap = Number.parseFloat(css.getPropertyValue('--polish-tooltip-gap')) || 8
    const below = rect.top < width / 2
    setPosition({ left: Math.max(edge, Math.min(rect.left, window.innerWidth - width - edge)), top: below ? rect.bottom + gap : rect.top - gap, below })
  }, [clear, shown, value, hasExtra])
  const leave = () => { clear(); timer.current = setTimeout(close, 120) }
  useEffect(() => {
    const node = ref.current
    // These permanent, inert samples only supply widths to TagOverflow.
    // Their visible copies own tooltip/focus behavior; measuring both duplicates table layout work.
    if (!node || node.closest?.('[data-tag-overflow-measure]')) return
    let active = true
    const key = {}
    const parent = node.closest?.('a, button, [role="button"], [role="tab"]')
    const read = () => {
      if (!active) return () => {}
      const nextClipped = node.scrollWidth > node.clientWidth || shown !== value
      return () => { if (active) { setClipped(nextClipped); setNested(Boolean(parent)) } }
    }
    const update = () => { if (active) scheduleMeasurement(key, read) }
    update()
    const stopObserving = observeElementResize([node], update)
    parent?.addEventListener?.('focus', open)
    parent?.addEventListener?.('blur', close)
    window.addEventListener?.('resize', update)
    return () => { active = false; cancelMeasurement(key); stopObserving(); parent?.removeEventListener?.('focus', open); parent?.removeEventListener?.('blur', close); window.removeEventListener?.('resize', update); clear() }
  }, [shown, value, open, close, clear])
  useEffect(() => {
    if (!position) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); close() } }
    document.addEventListener('keydown', escape, true)
    window.addEventListener?.('scroll', close, true)
    window.addEventListener?.('resize', close)
    return () => { document.removeEventListener('keydown', escape, true); window.removeEventListener?.('scroll', close, true); window.removeEventListener?.('resize', close) }
  }, [position, close])
  return <>
    <span {...props} ref={ref} title={fullText ?? value} className={[styles.text, className].filter(Boolean).join(' ')} data-text-tone={tone} data-truncated-text="" tabIndex={nested || !independentFocus ? undefined : clipped || hasExtra ? 0 : undefined} aria-describedby={position ? id : undefined} aria-label={props['aria-label'] ?? (fullText && fullText !== value ? fullText : shown !== value || clipped ? value : undefined)} onMouseEnter={open} onMouseLeave={leave} onFocus={open} onBlur={close}>{shown}</span>
    {position ? <TooltipBubble id={id} text={fullText ?? value} left={position.left} top={position.top} below={position.below} onMouseEnter={clear} onMouseLeave={leave} /> : null}
  </>
}
