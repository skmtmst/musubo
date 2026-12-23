'use client'

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Button from '@/components/shared/button'
import { PreviewFirst } from './preview-first'
import styles from './page-templates.module.css'
import detailStyles from '@/components/shared/detail-content.module.css'

/** page-templates.module.css の @container v8-page と同じ、単独描画時の境界。 */
export const DETAIL_COLUMNS_COLLAPSE_MAX_WIDTH = 1099
export function isDetailColumnsCollapsedWidth(width: number): boolean {
  return width > 0 && width <= DETAIL_COLUMNS_COLLAPSE_MAX_WIDTH
}

export const DetailColumnsCollapsedContext = createContext<boolean | null>(null)
/** 型の内側では実際のCSSの畳み状態を共有し、単独描画ではnullを返す。 */
export function useDetailColumnsCollapsed(): boolean | null { return useContext(DetailColumnsCollapsedContext) }

/** 詳細の本文と補助欄。狭い板では補助欄を畳み、操作は開いて使う。 */
export function DetailColumns({ children, aside, preview, asideLabel, expanded, onExpandedChange, presentation, variant, toggleLabel, showToggle = true, asideLayout, collapsedActions }: {
  /** 補助欄を開かずに使う、狭幅でも残す操作。 */
  collapsedActions?: ReactNode
  asideLayout?: 'detail'
  variant?: 'customer-look' | 'restaurant-inventory' | 'restaurant-tables' | 'restaurant-ledger' | 'analysis-history' | 'style-dashboard' | 'style-roster' | 'followup-editor'
  children: ReactNode
  preview?: ReactNode
  aside: ReactNode
  asideLabel: string
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  toggleLabel?: ReactNode
  showToggle?: boolean
  /** 補助欄自体がカードの枠を持つ板。既定の仕切り線は付けない。 */
  presentation?: 'card' | 'notification' | 'analysis'
}) {
  const asideId = useId()
  const hasAside = Boolean(preview || aside)
  const asideRef = useRef<HTMLElement>(null)
  const toggleRef = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState(false)
  useLayoutEffect(() => {
    const trigger = toggleRef.current
    if (!trigger) return
    // 畳み方は型のCSSが決める。画面やhookで幅の境界を複製しない。
    const measure = () => setCollapsed(getComputedStyle(trigger).display !== 'none')
    measure()
    const frame = trigger.closest('[data-page-template]') ?? trigger.parentElement
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    if (frame) observer?.observe(frame)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [hasAside, showToggle, variant])
  const scrollFrame = useRef(0)
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), [])
  const toggle = () => {
    cancelAnimationFrame(scrollFrame.current)
    const opening = !expanded
    onExpandedChange(opening)
    if (!opening) return
    // 狭幅の入口を利用者が開いたときだけ。開閉と共通倍率が描かれた後に位置を合わせる。
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = requestAnimationFrame(() => {
        if (!toggleRef.current || getComputedStyle(toggleRef.current).display === 'none') return
        const aside = asideRef.current
        const phone = aside?.querySelector<HTMLElement>('[data-line-preview-part="device-frame"]')
        if (!aside || !phone) return
        const rect = phone.getBoundingClientRect()
        if (rect.width > 0 && (rect.top < 0 || rect.bottom > window.innerHeight)) aside.scrollIntoView({ block: 'start', behavior: 'instant' })
      })
    })
  }
  return <DetailColumnsCollapsedContext.Provider value={collapsed}><div className={styles.detailColumns} data-detail-columns={variant} data-presentation={presentation} data-has-aside={hasAside || undefined}>
    {hasAside && showToggle ? <div ref={toggleRef} className={styles.detailColumnToggle}>
      <Button aria-expanded={expanded} aria-controls={asideId} onClick={toggle}>{toggleLabel ?? asideLabel}</Button>
      {collapsedActions}
    </div> : null}
    <div className={styles.detailColumnMain}>{children}</div>
    {hasAside ? <aside ref={asideRef} id={asideId} className={`${styles.detailColumnAside} ${detailStyles.surface}`} aria-label={asideLabel} data-expanded={expanded || undefined} data-detail-layout={asideLayout}><PreviewFirst preview={preview}>{aside}</PreviewFirst></aside> : null}
  </div></DetailColumnsCollapsedContext.Provider>
}
