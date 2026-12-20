'use client'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import styles from './phone-preview-fit-height.module.css'

/** これより小さくすると文字が読めないので、ここで止めて残りは列を送って見る。 */
const MIN_SCALE = 0.4

function scrollBox(start: HTMLElement): HTMLElement | null {
  for (let el = start.parentElement; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY
    if (overflow === 'auto' || overflow === 'scroll') return el
  }
  return null
}

/**
 * スマホの見本（LinePreview）を、右の列の残りの高さに合わせて縮める入れ物。
 * 列を送らずに上から下まで見せる。元の大きさより大きくはしない。
 * 幅に合わせて縮める PhonePreviewScale の高さ版で、スマホそのものは描かない（中身は LinePreview を渡す）。
 */
export function PhonePreviewFitHeight({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<{ scale: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const box = outer.current, content = body.current
    const column = box?.closest<HTMLElement>('[data-template-region="preview"]')
    if (!box || !content || !column || content.querySelector('[data-phone-preview-scale]')) return
    const page = scrollBox(column)
    const measure = () => {
      if (content.querySelector('[data-phone-preview-scale]')) { setFit(null); return }
      const natural = content.offsetHeight
      const style = getComputedStyle(column)
      const limit = parseFloat(style.maxHeight)
      if (!natural || !Number.isFinite(limit) || style.position !== 'sticky') { setFit(null); return }
      const columnTop = column.getBoundingClientRect().top
      const visibleBottom = Math.min(columnTop + limit, page ? page.getBoundingClientRect().bottom : window.innerHeight)
      const top = box.getBoundingClientRect().top + column.scrollTop
      const room = visibleBottom - top - parseFloat(style.paddingBottom || '0')
      const scale = Math.min(1, Math.max(MIN_SCALE, room / natural))
      const next = { scale: Math.round(scale * 1000) / 1000, height: Math.round(natural * scale) }
      setFit(current => current && current.scale === next.scale && current.height === next.height ? current : next)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(column)
    observer?.observe(content)
    if (page) observer?.observe(page)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])
  return (
    <div ref={outer} className={styles.root} data-fit-preview={fit ? fit.scale : undefined} style={fit ? { height: fit.height } : undefined}>
      <div ref={body} className={styles.body} style={fit ? { transform: `scale(${fit.scale})` } : undefined}>{children}</div>
    </div>
  )
}
