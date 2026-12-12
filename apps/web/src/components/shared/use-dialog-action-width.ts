import { useLayoutEffect, useRef } from 'react'

const controlSelector = 'button, a[href], [role="button"], [role="combobox"]'

function borderWidth(control: HTMLElement) {
  const style = getComputedStyle(control), used = parseFloat(style.width)
  const edges = style.boxSizing === 'border-box' ? 0 : ['padding-left', 'padding-right', 'border-left-width', 'border-right-width'].reduce((sum, name) => sum + (parseFloat(style.getPropertyValue(name)) || 0), 0)
  return Number.isFinite(used) ? used + edges : control.offsetWidth
}

/** 左の補助操作と、確認窓の末尾の同幅ペアを共通側で測る。 */
export function useDialogActionWidth() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    // 自前のDialogActionsには同じフックがある。生のfooterだけ外枠で扱う。
    if (root.hasAttribute('data-window-actions') && root.querySelector('[data-dialog-actions]')) return
    const leading = root.querySelector<HTMLElement>('[data-dialog-action-leading]')
    const main = leading?.nextElementSibling as HTMLElement | null
    const measure = () => {
      const buttons = [...root.querySelectorAll<HTMLButtonElement>('button:not([aria-hidden="true"])')]
        .filter(button => !leading?.contains(button))
      const style = getComputedStyle(root)
      const contentWidth = borderWidth(root) - ['padding-left', 'padding-right', 'border-left-width', 'border-right-width'].reduce((sum, name) => sum + (parseFloat(style.getPropertyValue(name)) || 0), 0)
      const pair = buttons.slice(-2)
      const equal = pair.length === 2 && pair[1].dataset.variant === 'danger'
      for (const button of root.querySelectorAll<HTMLElement>('[data-dialog-equal-action]')) {
        if (!equal || !pair.includes(button as HTMLButtonElement)) button.removeAttribute('data-dialog-equal-action')
      }
      if (equal) {
        // ペア両方の同幅指定を同期的に外し、祖先の余白とButtonの予約幅を含めて測る。
        for (const button of pair) button.removeAttribute('data-dialog-equal-action')
        const width = Math.max(...pair.map(borderWidth))
        if (width > 0) {
          const value = `${width}px`
          if (root.style.getPropertyValue('--dialog-equal-action-width') !== value) root.style.setProperty('--dialog-equal-action-width', value)
          for (const button of pair) button.setAttribute('data-dialog-equal-action', '')
          const gap = parseFloat(style.columnGap) || 8
          const pairValue = `${width * 2 + gap}px`
          if (root.style.getPropertyValue('--dialog-equal-pair-width') !== pairValue) root.style.setProperty('--dialog-equal-pair-width', pairValue)
          const group = pair[0].parentElement
          if (group && group === pair[1].parentElement) {
            group.setAttribute('data-dialog-equal-group', '')
            group.toggleAttribute('data-dialog-equal-stacked', contentWidth < width * 2 + gap)
          }
        }
      } else {
        if (root.style.getPropertyValue('--dialog-equal-action-width')) root.style.removeProperty('--dialog-equal-action-width')
        if (root.style.getPropertyValue('--dialog-equal-pair-width')) root.style.removeProperty('--dialog-equal-pair-width')
        root.removeAttribute('data-dialog-equal-group')
        for (const group of root.querySelectorAll('[data-dialog-equal-group]')) group.removeAttribute('data-dialog-equal-group')
        root.removeAttribute('data-dialog-equal-stacked')
        for (const group of root.querySelectorAll('[data-dialog-equal-stacked]')) group.removeAttribute('data-dialog-equal-stacked')
      }
      if (!leading || !main) return
      const width = Math.max(0, ...[...leading.querySelectorAll<HTMLElement>(controlSelector)].map(borderWidth))
      const value = `${width}px`
      if (root.style.getPropertyValue('--dialog-leading-min') !== value) root.style.setProperty('--dialog-leading-min', value)
      const center = Math.max(0, ...[...main.querySelectorAll<HTMLElement>(controlSelector)].map(borderWidth))
      root.toggleAttribute('data-dialog-actions-stacked', contentWidth < width * 2 + center + (parseFloat(style.columnGap) || 0) * 2)
    }
    measure()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resize?.observe(root)
    for (const control of root.querySelectorAll(controlSelector)) resize?.observe(control)
    // 子のButtonだけで処理中へ切り替わっても、予約幅とペアをそろえる。
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(measure)
    mutations?.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'data-variant', 'aria-busy'] })
    return () => { resize?.disconnect(); mutations?.disconnect() }
  })
  return ref
}
