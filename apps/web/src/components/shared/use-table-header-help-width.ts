'use client'

import { useLayoutEffect, type RefObject } from 'react'
import { scheduleTableMeasure } from './table-measure-batch'

function px(value: string): number {
  return parseFloat(value) || 0
}

function horizontalChrome(cell: Element): number {
  const css = getComputedStyle(cell)
  return px(css.paddingLeft) + px(css.paddingRight) + px(css.borderLeftWidth) + px(css.borderRightWidth)
}

function measureTextNodes(root: Element): number {
  const doc = root.ownerDocument || document
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let total = 0
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (!node.textContent?.trim()) continue
    const parent = node.parentElement
    if (!parent || parent.closest('.sr-only, [hidden], [aria-hidden="true"], [role="note"], [role="tooltip"]')) continue
    const range = doc.createRange()
    range.selectNodeContents(node)
    total += range.getBoundingClientRect().width
  }
  return total
}

function requiredHeaderWidth(th: HTMLElement): number {
  let helpWidth = 0
  const mark = th.querySelector('svg[data-help-mark]')
  if (mark) {
    let wrap: HTMLElement | null = mark.parentElement
    while (wrap && wrap.parentElement !== th) wrap = wrap.parentElement
    if (wrap) {
      const css = getComputedStyle(wrap)
      helpWidth = wrap.getBoundingClientRect().width + px(css.marginLeft) + px(css.marginRight)
    }
  }
  return Math.ceil(measureTextNodes(th) + helpWidth + horizontalChrome(th))
}

function requiredBodyCellWidth(td: Element): number {
  const chrome = horizontalChrome(td)
  if (td.querySelector('[data-truncated-text]')) return Math.ceil(chrome)
  const children = [...td.children].filter(
    (el) => !el.matches('.sr-only, [hidden], [aria-hidden="true"], [role="note"], [role="tooltip"]'),
  )
  if (children.length === 1) {
    const only = children[0]
    if (only.matches('[data-part="row-name"]')) {
      return Math.ceil(measureTextNodes(only) + horizontalChrome(only) + chrome)
    }
    const css = getComputedStyle(only)
    if (only.matches('svg, img, input') || css.display.startsWith('inline')) {
      return Math.ceil(only.getBoundingClientRect().width + chrome)
    }
  }
  return Math.ceil(measureTextNodes(td) + chrome)
}

/**
 * 固定レイアウト（table-layout: fixed）の共通表で、補足「？」を持つ見出し列が
 * 狭い画面幅で見出し＋「？」の実寸を下回るとき、余裕のある隣列から不足分だけを融通する。
 */
export function useTableHeaderHelpWidth(ref: RefObject<HTMLDivElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const frame = ref.current
    if (!frame) return
    const view = frame.ownerDocument.defaultView
    if (!view?.requestAnimationFrame) return

    const originals = new WeakMap<HTMLElement, string>()
    let appliedTargets: HTMLElement[] = []
    let appliedWidth = -1
    let lastWidth = -1
    let active = true
    let cancel: (() => void) | null = null
    const taskKey = {}

    const restoreTargets = () => {
      for (const target of appliedTargets) {
        const original = originals.get(target) ?? ''
        if (target.style.width !== original) target.style.width = original
      }
      appliedTargets = []
      appliedWidth = -1
    }

    if (!enabled) return

    const run = () => {
      cancel = null
      if (!active) return
      const table = frame.querySelector<HTMLTableElement>(':scope > table')
      if (!table || !table.querySelector(':scope > thead > tr > th svg[data-help-mark]')) {
        if (appliedTargets.length === 0) return
        return () => {
          restoreTargets()
        }
      }
      if (getComputedStyle(table).display === 'block') return

      const currentWidth = Math.round(table.getBoundingClientRect().width)
      lastWidth = Math.round(frame.getBoundingClientRect().width)
      if (!currentWidth) return

      if (appliedTargets.length > 0 && appliedWidth !== currentWidth) {
        return () => {
          restoreTargets()
          schedule()
        }
      }

      const headRow = table.querySelector<HTMLTableRowElement>(':scope > thead > tr')
      if (!headRow || headRow.querySelector('[colspan]')) return
      const headCells = [...headRow.children].filter((el): el is HTMLTableCellElement => el instanceof HTMLTableCellElement)
      if (headCells.length < 2) return

      const actual = headCells.map((th) => th.getBoundingClientRect().width)
      const required = headCells.map((th) =>
        th.querySelector('svg[data-help-mark]') && actual[headCells.indexOf(th)] > 0 ? requiredHeaderWidth(th) : 0,
      )
      const deficits = headCells.map((_, index) => Math.max(0, Math.ceil(required[index] - actual[index])))
      const totalDeficit = deficits.reduce((sum, value) => sum + value, 0)

      if (totalDeficit <= 0) return

      const bodyRows = [...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')].filter(
        (row) => !row.querySelector('[colspan]') && row.getBoundingClientRect().width > 0,
      )
      const floors = headCells.map((th, index) => {
        if (!actual[index] || deficits[index] > 0) return Math.ceil(actual[index] + deficits[index])
        const headFloor = requiredHeaderWidth(th)
        const bodyFloor = Math.max(
          0,
          ...bodyRows.map((row) => {
            const cell = row.children[index]
            return cell ? requiredBodyCellWidth(cell) : 0
          }),
        )
        return Math.max(headFloor, bodyFloor)
      })

      const spares = headCells.map((_, index) =>
        deficits[index] > 0 || !actual[index] ? 0 : Math.max(0, Math.floor(actual[index] - floors[index])),
      )
      const totalSpare = spares.reduce((sum, value) => sum + value, 0)
      if (totalSpare <= 0) return

      const borrowTotal = Math.min(totalDeficit, totalSpare)
      const next = actual.map((width, index) => {
        if (!width) return 0
        if (deficits[index] > 0) {
          const share = Math.round((borrowTotal * deficits[index]) / totalDeficit)
          return Math.floor(width) + share
        }
        if (spares[index] > 0) {
          const cut = (borrowTotal * spares[index]) / totalSpare
          return Math.max(floors[index], Math.floor(width - cut))
        }
        return Math.floor(width)
      })

      const targetSum = Math.round(actual.reduce((sum, value) => sum + value, 0))
      let diff = targetSum - next.reduce((sum, value) => sum + value, 0)
      if (diff > 0) {
        const helpIndex = deficits.findIndex((value) => value > 0)
        if (helpIndex >= 0) next[helpIndex] += diff
      } else if (diff < 0) {
        const donorOrder = spares
          .map((spare, index) => ({ index, spare }))
          .filter((item) => item.spare > 0)
          .sort((a, b) => b.spare - a.spare)
        for (const donor of donorOrder) {
          if (diff === 0) break
          const room = Math.max(0, next[donor.index] - floors[donor.index])
          const take = Math.min(-diff, room)
          next[donor.index] -= take
          diff += take
        }
      }

      const cols = [...table.querySelectorAll<HTMLElement>(':scope > colgroup > col')]
      const targets = cols.length === headCells.length ? cols : headCells

      return () => {
        for (const [index, target] of targets.entries()) {
          if (!actual[index]) continue
          if (!originals.has(target)) originals.set(target, target.style.width)
          const value = `${next[index]}px`
          if (target.style.width !== value) target.style.width = value
        }
        appliedTargets = targets
        appliedWidth = currentWidth
      }
    }

    const schedule = () => {
      if (!active || cancel) return
      cancel = scheduleTableMeasure(view, taskKey, run)
    }

    const mutation = new MutationObserver(() => schedule())
    mutation.observe(frame, { childList: true, subtree: true, characterData: true })
    const resize =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const nextWidth = Math.round(frame.getBoundingClientRect().width)
            if (lastWidth >= 0 && nextWidth === lastWidth) return
            schedule()
          })
    resize?.observe(frame)
    schedule()
    const fonts = frame.ownerDocument.fonts
    if (fonts && fonts.status !== 'loaded') {
      void fonts.ready.then(() => {
        if (!active) return
        appliedWidth = -1
        schedule()
      })
    }

    return () => {
      active = false
      cancel?.()
      cancel = null
      mutation.disconnect()
      resize?.disconnect()
      restoreTargets()
    }
  }, [ref, enabled])
}
