'use client'

import { useEffect, useRef, useSyncExternalStore, type HTMLAttributes, type ReactNode } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import Button from '@/components/shared/button'
import styles from './preview-visibility.module.css'

/** 右のプレビューを隠したかどうか。人ごとに、作る・編集の画面すべてで共通（このブラウザーに覚える）。 */
const STORAGE_KEY = 'musubo:create-preview-hidden'
const CHANGE_EVENT = 'musubo:create-preview-hidden-change'
/** これより小さくは縮めない。足りない分は欄の中を送る。 */
/** 縮める相手：スマホの枠（題の行は含めない）。 */
const PHONE_FRAME = '[data-line-preview-part="device-frame"]'

export const PREVIEW_MIN_SCALE = 0.5

/** 縦に送れるいちばん近い親。 */
function scrollParent(aside: HTMLElement): HTMLElement | null {
  for (let parent = aside.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const overflow = window.getComputedStyle(parent).overflowY
    if (overflow === 'auto' || overflow === 'scroll') return parent
  }
  return null
}

/** 列の上端から、縦に送れるいちばん近い親の下端までの高さ。送れる親が無ければ 0。 */
function visibleRoom(aside: HTMLElement): number {
  const parent = scrollParent(aside)
  return parent ? parent.getBoundingClientRect().top + parent.clientTop + parent.clientHeight - aside.getBoundingClientRect().top : 0
}

function readHidden(): boolean {
  try { return window.localStorage.getItem(STORAGE_KEY) === '1' } catch { return false }
}
function subscribe(notify: () => void) {
  window.addEventListener('storage', notify)
  window.addEventListener(CHANGE_EVENT, notify)
  return () => { window.removeEventListener('storage', notify); window.removeEventListener(CHANGE_EVENT, notify) }
}
export function setPreviewHidden(hidden: boolean) {
  try { window.localStorage.setItem(STORAGE_KEY, hidden ? '1' : '0') } catch { /* 覚えられない環境では、この画面だけで切り替える */ }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}
export function usePreviewHidden(): boolean {
  return useSyncExternalStore(subscribe, readHidden, () => false)
}

/** 隠しているあいだだけ、題の行の右に出す。狭い板では型の「プレビューを見る」（窓で開く）に任せる。 */
export function PreviewShowButton() {
  const hidden = usePreviewHidden()
  if (!hidden) return null
  return <span className={styles.show} data-preview-toggle="show"><Button size="compact" onClick={() => setPreviewHidden(false)}><Eye size={16} aria-hidden="true" />プレビューを見る</Button></span>
}

/**
 * 右のプレビューの列。［プレビューを隠す］で列ごと畳み、入力欄を全幅に広げる。
 * 中身が列の高さに収まらないときは、上から下まで見えるようにスマホの見本を縮める（下限あり）。
 */
export function PreviewAside({ children, contentClassName, headingRow = false, ...props }: HTMLAttributes<HTMLElement> & { children: ReactNode; contentClassName?: string
  /** Pen C01・A21：［プレビューを隠す］を列の題と同じ行に置く。渡した画面だけ（カルーセル・来店スタンプ）。ほかの画面（リッチメニュー・リッチメッセージなど）は今までどおり。 */
  headingRow?: boolean }) {
  const hidden = usePreviewHidden()
  const asideRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const aside = asideRef.current
    const content = contentRef.current
    if (!aside || !content || hidden) return
    let frame = 0
    const fit = () => {
      // 列の高さは、いま見えている高さ（送れる親の下端まで）までにする。収まらない分は列の中で送れる。
      aside.style.removeProperty('max-height')
      delete aside.dataset.previewScale
      const phone = content.querySelector<HTMLElement>(PHONE_FRAME)
      const fits = phone && !phone.closest('[data-fit-preview]') ? phone : null
      fits?.style.removeProperty('zoom')
      const style = window.getComputedStyle(aside)
      const maxHeight = Number.parseFloat(style.maxHeight)
      if (!Number.isFinite(maxHeight) || maxHeight <= 0) return
      const visible = visibleRoom(aside)
      const limit = visible > 0 ? Math.min(maxHeight, visible) : maxHeight
      if (limit < maxHeight && (style.overflowY === 'auto' || style.overflowY === 'scroll')) aside.style.setProperty('max-height', `${limit}px`)
      // 縮めるのはスマホの枠だけ。題と「？」・まわりの説明は小さくしない（押せる大きさを保つ）。画面が自分で縮めている見本には手を出さない。
      if (!fits) return
      const pad = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
      const natural = aside.scrollHeight - pad
      const phoneHeight = fits.getBoundingClientRect().height
      const room = limit - pad
      if (natural <= room || phoneHeight <= 0) return
      const scale = Math.round(Math.max(PREVIEW_MIN_SCALE, Math.min(1, (room - (natural - phoneHeight)) / phoneHeight)) * 100) / 100
      if (scale >= 1) return
      fits.style.setProperty('zoom', String(scale))
      aside.dataset.previewScale = String(scale)
    }
    const queue = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit) }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(queue)
    observer?.observe(aside)
    observer?.observe(content)
    window.addEventListener('resize', queue)
    const scroller = scrollParent(aside)
    scroller?.addEventListener('scroll', queue, { passive: true })
    queue()
    return () => {
      cancelAnimationFrame(frame); observer?.disconnect(); window.removeEventListener('resize', queue); scroller?.removeEventListener('scroll', queue)
      aside.style.removeProperty('max-height'); content.querySelector<HTMLElement>(PHONE_FRAME)?.style.removeProperty('zoom')
    }
  }, [hidden])

  /* Pen C01 icVZ5・A21 opZFm：［プレビューを隠す］は列の題（届き方・お客さまの見え方）と同じ行の右。
     題で始まらない列では、今までどおり題の上の行に置く（CSS が中身の先頭を見て決める）。 */
  return <aside {...props} ref={asideRef} hidden={hidden || undefined} data-preview-collapsed={hidden || undefined}>
    <div ref={contentRef} className={[styles.content, contentClassName].filter(Boolean).join(' ')} data-preview-heading-row={headingRow || undefined}>
      <div className={styles.hide} data-preview-toggle="hide"><Button size="compact" onClick={() => setPreviewHidden(true)}><EyeOff size={16} aria-hidden="true" />プレビューを隠す</Button></div>
      {children}
    </div>
  </aside>
}
