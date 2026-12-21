'use client'

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Settings } from 'lucide-react'
import Button from '@/components/shared/button'
import { MENU_PORTAL_MARGIN } from '@/components/shared/menu-portal'
import { OVERLAY_MODAL_OPEN_EVENT } from '@/components/shared/overlay-utils'
import { isImeComposing } from '@/components/shared/ime'
import surface from '@/components/shared/select-menu.module.css'
import styles from './settings-navigation.module.css'

/** 狭い目次は本文を動かさず重ねる。閉じても認証・移動の状態を保持する。 */
export default function SettingsNavigation({ children, className }: { children: ReactNode; className?: string }) {
  const contentId = useId()
  const ref = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const frame = ref.current?.closest('[data-page-template]')
    if (!frame) return
    const measure = () => {
      const collapsed = Boolean(ref.current?.querySelector('[data-settings-nav="inline"]')) && frame.getBoundingClientRect().width < 1100
      setNarrow(collapsed)
      if (!collapsed) setOpen(false)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const panel = content.current
    const button = trigger.current?.querySelector('button')
    if (!panel || !button) return
    const resetPosition = () => { panel.style.top = ''; panel.style.left = ''; panel.style.maxHeight = '' }
    if (!narrow || !open) { try { panel.hidePopover?.() } catch { /* 非対応のDOM環境ではhiddenを使う。 */ } resetPosition(); return }
    const position = () => {
      const bounds = button.getBoundingClientRect()
      if (bounds.bottom < 0 || bounds.top > innerHeight) { setOpen(false); return }
      const gap = parseFloat(getComputedStyle(panel).getPropertyValue('--space-4')) || 4
      panel.style.top = `${bounds.bottom + gap}px`
      panel.style.left = `${Math.max(MENU_PORTAL_MARGIN, Math.min(bounds.left, innerWidth - panel.getBoundingClientRect().width - MENU_PORTAL_MARGIN))}px`
      panel.style.maxHeight = `${Math.max(0, innerHeight - bounds.bottom - gap - MENU_PORTAL_MARGIN)}px`
    }
    try { panel.showPopover?.() } catch { /* 非対応のDOM環境ではhiddenを使う。 */ }
    position()
    panel.querySelector<HTMLElement>('a[href],button')?.focus({ preventScroll: true })
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); resetPosition() }
  }, [narrow, open])
  useEffect(() => {
    if (!narrow || !open) return
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!content.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event)) return
      event.preventDefault()
      setOpen(false)
      trigger.current?.querySelector('button')?.focus({ preventScroll: true })
    }
    const close = () => setOpen(false)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    document.addEventListener(OVERLAY_MODAL_OPEN_EVENT, close)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); document.removeEventListener('keydown', escape); document.removeEventListener(OVERLAY_MODAL_OPEN_EVENT, close) }
  }, [narrow, open])
  return <nav aria-label="この設定の目次" ref={ref} className={[styles.navigation, className].filter(Boolean).join(' ')} data-template-region="navigation" data-settings-collapsed={narrow || undefined}>
    <div ref={trigger} hidden={!narrow} className={styles.toggle}><Button aria-controls={contentId} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(value => !value)} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) } }} icon={<Settings aria-hidden="true" />}>設定内の移動<ChevronDown aria-hidden="true" /></Button></div>
    <div id={contentId} ref={content} popover={narrow ? 'manual' : undefined} hidden={narrow && !open} role={narrow ? 'dialog' : undefined} aria-label={narrow ? '設定内の移動' : undefined} className={[styles.content, narrow ? surface.surface : null].filter(Boolean).join(' ')} onClick={event => { if (narrow && event.target instanceof Element && event.target.closest('a[href]')) { setOpen(false); trigger.current?.querySelector('button')?.focus({ preventScroll: true }) } }}>{children}</div>
  </nav>
}

/** 左目次と伸びる本文を並べる。狭い板では本文を全幅にする。 */
export function SettingsBody({ children }: { children: ReactNode }) {
  return <div className={styles.body}>{children}</div>
}

/** 中央へ余った幅を渡し、補足は共通の幅と間隔で隣に置く。 */
export function SettingsColumns({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return <div className={styles.columns} data-settings-columns data-has-aside={Boolean(aside)}><div className={styles.main} data-settings-main>{children}</div>{aside ? <aside className={styles.rail} data-settings-rail aria-label="補足">{aside}</aside> : null}</div>
}
