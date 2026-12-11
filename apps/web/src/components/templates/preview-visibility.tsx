'use client'

import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react'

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

/**
 * 常時表示する右のプレビュー列。狭い板での畳み方と入口は画面の型に任せる。
 * 中身が列の高さに収まらないときは、上から下まで見えるようにスマホの見本を縮める（下限あり）。
 */
export function PreviewAside({ children, contentClassName, ...props }: HTMLAttributes<HTMLElement> & { children: ReactNode; contentClassName?: string }) {
  const asideRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const aside = asideRef.current
    const content = contentRef.current
    if (!aside || !content || content.querySelector('[data-phone-preview-scale]')) return
    let frame = 0
    const fit = () => {
      if (content.querySelector('[data-phone-preview-scale]')) return
      // 列の高さは、いま見えている高さ（送れる親の下端まで）までにする。収まらない分は列の中で送れる。
      aside.style.removeProperty('max-height')
      delete aside.dataset.previewScale
      const phone = content.querySelector<HTMLElement>(PHONE_FRAME)
      const fits = phone && !phone.closest('[data-fit-preview], [data-phone-preview-scale]') ? phone : null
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
  }, [])

  return <aside {...props} ref={asideRef}>
    <div ref={contentRef} className={contentClassName}>{children}</div>
  </aside>
}
