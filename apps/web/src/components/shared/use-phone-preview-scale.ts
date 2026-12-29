'use client'
import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { phonePreviewHeight, phonePreviewNaturalHeight, phonePreviewScale, previewFooterBoundary, previewTrailingHeight } from './phone-preview-sizing'

import { PhonePreviewSizingContext } from './phone-preview-scale'

const pixels = (value: string) => /^\d+(?:\.\d+)?px$/.test(value) ? parseFloat(value) : null
const NON_LAYOUT_TRANSITION = /^(?:(?:background|border|outline|scrollbar|text-decoration|caret|accent|column-rule)-color|color|fill|stroke|box-shadow|text-shadow|filter|backdrop-filter)$/

/** 影も含めて横の切り抜き端へ収める。見本自身の器からは影をはみ出してよい。 */
function shadowWidthScale(node: HTMLElement, phone: HTMLElement, width: number, shadow: string) {
  let left = 0, right = 0
  for (const value of shadow.split(/,(?![^()]*\))/)) {
    if (value.includes('inset')) continue
    const [x = 0, , blur = 0, spread = 0] = value.replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g)?.map(parseFloat) ?? []
    const soft = Math.max(0, blur * 2 + spread)
    left = Math.max(left, soft - x); right = Math.max(right, soft + x)
  }
  const available = (node.clientWidth || node.getBoundingClientRect().width) / width
  let limit = available
  const rect = phone.getBoundingClientRect(), center = (rect.left + rect.right) / 2
  const unit = node.offsetWidth ? node.getBoundingClientRect().width / node.offsetWidth : 1
  for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const css = getComputedStyle(parent)
    if (!/(auto|scroll|hidden|clip)/.test(css.overflowX) || !parent.clientWidth) continue
    const box = parent.getBoundingClientRect(), zoom = parent.offsetWidth ? box.width / parent.offsetWidth : 1
    const scrolls = /auto|scroll/.test(css.overflowX) && parent.scrollWidth > parent.clientWidth
    const start = box.left + (parent.clientLeft - (scrolls ? parent.scrollLeft : 0)) * zoom
    const end = start + (scrolls ? parent.scrollWidth : parent.clientWidth) * zoom
    limit = Math.min(limit, (center - start) / ((width / 2 + left) * unit), (end - center) / ((width / 2 + right) * unit))
  }
  // zoomの文字列化で端を越さないよう、小数6桁で内側へ丸める。
  return Math.max(0, limit < available ? Math.floor(limit * 1e6) / 1e6 : limit)
}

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

/** 通常の見本は中身へ縦に伸ばし、固定の器を選んだ見本は幅だけに合わせる。 */
export function usePhonePreviewScale(enabled: boolean, sizing: 'content' | 'fixed' = 'content') {
  const previewSizing = useContext(PhonePreviewSizingContext)
  const ref = useRef<HTMLElement>(null)
  const [scale, setScale] = useState(1)
  const [height, setHeight] = useState<number>()
  useLayoutEffect(() => {
    if (!enabled) { setScale(1); setHeight(undefined); return }
    const node = ref.current
    if (!node) return
    let frame = 0, pendingGrowOnly = true
    let naturalHeight: number | undefined
    const context = node.closest<HTMLElement>('[data-template-region="preview"], aside, [role="dialog"]') ?? node.parentElement
    const content = node.querySelector<HTMLElement>('[data-phone-preview-content]')
    const page = node.closest('[data-page-template="create"]')
    const main = page?.querySelector<HTMLElement>('[data-template-region="content"]')
    const footer = page?.querySelector<HTMLElement>('[data-template-region="footer"]')
    const measure = (growOnly = false) => {
      const phone = node.querySelector<HTMLElement>('[data-line-preview-part="device-frame"]')
      if (!phone || !phone.getBoundingClientRect().width) return
      const style = getComputedStyle(phone), rootStyle = getComputedStyle(node)
      const width = parseFloat(style.width)
      if (!Number.isFinite(width) || width <= 0) return
      if (sizing === 'fixed') {
        const next = Math.min(1, (node.clientWidth || node.getBoundingClientRect().width) / width)
        setScale(current => Math.abs(current - next) < .001 ? current : next)
        setHeight(undefined)
        return
      }
      const widthScale = shadowWidthScale(node, phone, width, style.boxShadow)
      const minimum = parseFloat(rootStyle.getPropertyValue('--v8-line-phone-compact-height')) || 410
      const preferred = parseFloat(rootStyle.getPropertyValue('--v8-line-preview-width')) || width
      const roomWidth = Math.min(widthScale * width, preferred)
      const region = node.closest('[role="dialog"], [data-phone-preview-boundary], [data-template-region="preview"], aside, [data-card-height="equal"]')
      if (previewSizing === 'card' && region?.getAttribute('data-card-height') === 'equal') {
        // 並ぶカードでは画面下端に掛かる段も幅基準にそろえる。窓と右欄は従来の高さ調整を保つ。
        const next = phonePreviewScale(roomWidth, minimum, width, minimum)
        setScale(current => Math.abs(current - next) < 0.001 ? current : next)
        setHeight(undefined)
        return
      }
      const top = phone.getBoundingClientRect().top
      const viewport = window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : window.innerHeight
      let bottom = viewport, clipBottom = Infinity
      let trailingBoundary: Element | null = context
      for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const css = getComputedStyle(parent)
        if (/(auto|scroll|hidden|clip)/.test(css.overflowY) && parent.clientHeight > 0) {
          const limit = heightBoundary(parent)
          if (limit !== null) { bottom = Math.min(bottom, limit); clipBottom = Math.min(clipBottom, limit) }
          // 本文の底はすでにフッターの手前。そこを越えて同じフッターを二度引かない。
          if (parent.hasAttribute('data-window-body') || parent.hasAttribute('data-phone-preview-boundary')) {
            if (trailingBoundary?.contains(parent)) trailingBoundary = parent
          }
        }
      }
      const edge = parseFloat(rootStyle.getPropertyValue('--v8-line-preview-edge-gap')) || 12
      const visible = top >= 0 && top < bottom
      // 画面外の見本は幅だけ合わせる。ページを送るたびに米粒サイズへ潰さない。
      const next = phonePreviewScale(roomWidth, visible ? bottom - top - edge : minimum, width, minimum)
      if (growOnly && !visible) return
      setScale(current => {
        const fitted = growOnly ? Math.min(widthScale, Math.max(current, next)) : next
        return current <= fitted && Math.abs(current - fitted) < 0.001 ? current : fitted
      })
      // 一覧のカード・体験の固定舞台・親の高さに追従するiframeは従来の器を保つ。
      const canGrow = context?.matches('aside, [data-template-region="preview"], [role="dialog"]') && !node.closest('[data-style-experience]') && !node.querySelector('iframe')
      if (!context || !canGrow || !content) { setHeight(undefined); return }
      const natural = growOnly && naturalHeight !== undefined ? naturalHeight : phonePreviewNaturalHeight(phone, content, minimum)
      naturalHeight = natural
      // クーポンのように縦に長いカードは、いつも全体を見せる（下の説明は列を送って読む）。残りの高さを見ないので、伸び縮みを繰り返さない。
      if (content.querySelector('[data-preview-full]')) { setHeight(current => current !== undefined && Math.abs(current - natural) < 1 ? current : natural); return }
      const trailing = previewTrailingHeight(node, trailingBoundary ?? context)
      const shadow = style.boxShadow.split(/,(?![^()]*\))/).reduce((maximum, value) => {
        if (value.includes('inset')) return maximum
        const lengths = value.replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g)?.map(parseFloat) ?? []
        return Math.max(maximum, (lengths[1] || 0) + (lengths[2] || 0) * 2 + (lengths[3] || 0))
      }, 0)
      const growthBottom = Math.min(bottom, previewFooterBoundary(node, viewport))
      const available = Math.min(growthBottom - edge - trailing, clipBottom - shadow * next) - top
      const grown = phonePreviewHeight(minimum, natural, visible ? available : minimum * next, next)
      setHeight(current => growOnly ? Math.max(current ?? minimum, grown) : current !== undefined && Math.abs(current - grown) < 1 ? current : grown)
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
    if (context) observer?.observe(context)
    if (content) { observer?.observe(content); for (const child of content.children) observer?.observe(child) }
    if (main) for (const child of main.children) observer?.observe(child)
    if (footer) observer?.observe(footer)
    // 固定高さの列でも、見本の上へ後から注意書きが足された時は位置を測り直す。
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(records => {
      if (records.some(record => record.type === 'childList' || record.type === 'characterData')) {
        if (content) for (const child of content.children) observer?.observe(child)
        if (main) for (const child of main.children) observer?.observe(child)
        queue()
      }
    })
    if (context) mutations?.observe(context, { childList: true, characterData: true, subtree: true })
    if (main) mutations?.observe(main, { childList: true, characterData: true, subtree: true })
    // 窓の開閉の動きが終わった位置で測り直す。見本自身の変化と色の変化では測り直さない。
    const onDialogMotion = (event: Event) => {
      if (event.target instanceof Node && node.contains(event.target)) return
      if ('propertyName' in event && typeof event.propertyName === 'string' && NON_LAYOUT_TRANSITION.test(event.propertyName)) return
      queue()
    }
    const dialog = node.closest('[role="dialog"]')
    dialog?.addEventListener('animationend', onDialogMotion)
    dialog?.addEventListener('transitionend', onDialogMotion)
    document.fonts?.addEventListener('loadingdone', queue)
    node.addEventListener('load', queue, true)
    window.addEventListener('resize', queue)
    window.visualViewport?.addEventListener('resize', queue)
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      cancelAnimationFrame(frame); observer?.disconnect(); mutations?.disconnect()
      dialog?.removeEventListener('animationend', onDialogMotion)
      dialog?.removeEventListener('transitionend', onDialogMotion)
      document.fonts?.removeEventListener('loadingdone', queue)
      node.removeEventListener('load', queue, true)
      window.removeEventListener('resize', queue)
      window.visualViewport?.removeEventListener('resize', queue)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [enabled, sizing, previewSizing])
  return { ref, scale, height }
}
