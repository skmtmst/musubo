'use client'

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Settings } from 'lucide-react'
import Button from '@/components/shared/button'
import styles from './settings-navigation.module.css'

/** 設定の目次は板の幅1100未満で開閉口に畳む。中身・権限・移動先はそのまま使う。 */
export default function SettingsNavigation({ children, className }: { children: ReactNode; className?: string }) {
  const contentId = useId()
  const ref = useRef<HTMLElement>(null)
  const [narrow, setNarrow] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const frame = ref.current?.closest('[data-page-template]')
    if (!frame) return
    const measure = () => setNarrow(Boolean(ref.current?.querySelector('[data-settings-nav="inline"]')) && frame.getBoundingClientRect().width < 1100)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [])
  return <nav aria-label="この設定の目次" ref={ref} className={[styles.navigation, className].filter(Boolean).join(' ')} data-template-region="navigation" data-settings-collapsed={narrow || undefined}>
    {narrow ? <div className={styles.toggle}><Button aria-controls={contentId} aria-expanded={open} onClick={() => setOpen(value => !value)} icon={<Settings aria-hidden="true" />}>設定内の移動<ChevronDown aria-hidden="true" /></Button></div> : null}
    <div id={contentId} hidden={narrow && !open} className={styles.content}>{children}</div>
  </nav>
}

/** 同じ目次と設定本文を持つ画面の共通の並び。 */
export function SettingsBody({ children }: { children: ReactNode }) {
  return <div className={styles.body}>{children}</div>
}
