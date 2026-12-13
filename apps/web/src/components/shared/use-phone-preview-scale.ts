'use client'
import { useLayoutEffect, useRef, useState } from 'react'
import { phonePreviewScale } from './phone-preview-sizing'

const pixels = (value: string) => /^\d+(?:\.\d+)?px$/.test(value) ? parseFloat(value) : null

/** 高さautoの親は壁にしない。枠が縮むたびに親も縮む循環を避ける。 */
function heightBoundary(parent: HTMLElement): number | null {
  const rect = parent.getBoundingClientRect(), css = getComputedStyle(parent)
  if (parent.hasAttribute('data-phone-preview-boundary')) return rect.bottom
  const maximum = pixels(css.maxHeight)
  if (maximum !== null) return rect.top + maximum
  if (parent.hasAttribute('data-window-body')) {
    const dialog = parent.closest<HTMLElement>('[role="dialog"]')
    if (dialog) {
      const maximum = pixels(getComputedStyle(dialog).maxHeight)
      if (maximum !== null) {
        const panel = dialog.getBoundingClientRect()
        return panel.top + maximum - Math.max(0, panel.bottom - rect.bottom)
      }
    }
  }
  return null
}

/** LINE・LIFF共通。短い器と、その中の文字・画像・帯を同じ倍率で収める。 */
export function usePhonePreviewScale(enabled: boolean) {
  const ref = useRef<HTMLElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    if (!enabled) { setScale(1); return }
    const node = ref.current
    if (!node) return
    let frame = 0, pendingGrowOnly = true
    const measure = (growOnly = false) => {
      const phone = node.querySelector<HTMLElement>('[data-line-preview-part="device-frame"]')
      if (!phone || !phone.getBoundingClientRect().width) return
      const style = getComputedStyle(phone), rootStyle = getComputedStyle(node)
      const width = parseFloat(style.width), height = parseFloat(style.height)
      const preferred = parseFloat(rootStyle.getPropertyValue('--v8-line-preview-width')) || width
      const roomWidth = Math.min(node.clientWidth || node.getBoundingClientRect().width, preferred)
      const region = node.closest('[role="dialog"], [data-phone-preview-boundary], [data-template-region="preview"], aside, [data-card-height="equal"]')
      if (region?.getAttribute('data-card-height') === 'equal') {
        // 並ぶカードの格子では行が画面下端に掛かってもカード幅基準で同じ倍率にそろえる。
        const next = phonePreviewScale(roomWidth, height, width, height)
        setScale(current => Math.abs(current - next) < 0.001 ? current : next)
        return
      }
      const top = phone.getBoundingClientRect().top
      const viewport = window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : window.innerHeight
      let bottom = viewport
      for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const css = getComputedStyle(parent)
        if (/(auto|scroll|hidden|clip)/.test(css.overflowY) && parent.clientHeight > 0) {
          const limit = heightBoundary(parent)
          if (limit !== null) bottom = Math.min(bottom, limit)
        }
      }
      const edge = parseFloat(rootStyle.getPropertyValue('--v8-line-preview-edge-gap')) || 12
      const visible = top >= 0 && top < bottom
      // 画面外の見本は幅だけ合わせる。ページを送るたびに米粒サイズへ潰さない。
      const next = phonePreviewScale(roomWidth, visible ? bottom - top - edge : height, width, height)
      if (growOnly && !visible) return
      setScale(current => {
        const fitted = growOnly ? Math.max(current, next) : next
        return Math.abs(current - fitted) < 0.001 ? current : fitted
      })
    }
    const schedule = (growOnly: boolean) => {
      pendingGrowOnly = frame ? pendingGrowOnly && growOnly : growOnly
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { const grow = pendingGrowOnly; frame = 0; measure(grow) })
    }
    const queue = () => schedule(false)
    // ページを送って見やすい位置へ来たら戻す。下端に近づくたびには縮めない。
    const onScroll = (event: Event) => { if (!(event.target instanceof Node && node.contains(event.target))) schedule(true) }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(queue)
    observer?.observe(node)
    const context = node.closest('[role="dialog"], [data-template-region="preview"], aside') ?? node.parentElement
    if (context) observer?.observe(context)
    // 固定高さの列でも、見本の上へ後から注意書きが足された時は位置を測り直す。
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(records => { if (records.some(record => !node.contains(record.target))) queue() })
    if (context) mutations?.observe(context, { childList: true, characterData: true, subtree: true })
    const dialog = node.closest('[role="dialog"]')
    dialog?.addEventListener('animationend', queue)
    dialog?.addEventListener('transitionend', queue)
    window.addEventListener('resize', queue)
    window.visualViewport?.addEventListener('resize', queue)
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      cancelAnimationFrame(frame); observer?.disconnect(); mutations?.disconnect()
      dialog?.removeEventListener('animationend', queue)
      dialog?.removeEventListener('transitionend', queue)
      window.removeEventListener('resize', queue)
      window.visualViewport?.removeEventListener('resize', queue)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [enabled])
  return { ref, scale }
}
