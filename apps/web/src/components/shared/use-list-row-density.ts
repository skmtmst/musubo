'use client'

import { useLayoutEffect, type RefObject } from 'react'
import { listRowContentLines } from './list-row-density.mjs'
import { scheduleTableMeasure } from './table-measure-batch'

/** : the table owns density, including wrapping, loading and filtering. */
export function useListRowDensity(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const table = ref.current
    const view = table?.ownerDocument.defaultView
    if (!table || !view?.requestAnimationFrame) return
    let cancel: (() => void) | null = null
    let disposed = false
    let measureAll = true
    let lastWidth = -1
    let lastMode = ''
    let lastColumnWidths = ''
    const dirtyRows = new Set<HTMLElement>()
    const measuredRows = new WeakSet<HTMLElement>()
    const watchedCells = new Set<Element>()
    let sizes: ResizeObserver | null = null
    const syncWatchedCells = (sampleRow: HTMLElement | undefined) => {
      if (!sizes) return
      const nextCells = new Set<Element>(sampleRow ? [...sampleRow.children] : [])
      for (const cell of watchedCells) {
        if (!nextCells.has(cell)) {
          sizes.unobserve?.(cell)
          watchedCells.delete(cell)
        }
      }
      for (const cell of nextCells) {
        if (!watchedCells.has(cell)) {
          sizes.observe(cell)
          watchedCells.add(cell)
        }
      }
    }
    const taskKey = {}
    const measure = () => {
      if (disposed || cancel) return
      cancel = scheduleTableMeasure(view, taskKey, () => {
        cancel = null
        if (disposed) return
        const list = table.closest('[data-list-skeleton], [data-page-template="list"]')
          || table.dataset.tablePresentation === 'template-list'
        const dedicated = table.dataset.tablePresentation && !['template-list', 'event-list'].includes(table.dataset.tablePresentation)
          || table.dataset.tableDensity || table.dataset.density
        const generalCard = table.closest('[data-design-part="card"]') && !dedicated
          && !table.hasAttribute('data-column-layout') && !table.hasAttribute('data-grid-table')
        const mode = `${Boolean(list)}:${Boolean(dedicated)}:${Boolean(generalCard)}`
        const width = Math.round(table.getBoundingClientRect().width)
        const rows = [...table.querySelectorAll<HTMLElement>('[data-shared-part="list-row"], tbody > tr')].filter(
          (row) => row.getAttribute('aria-hidden') !== 'true' && !row.querySelector('[colspan]') && !row.closest('[role="dialog"]'),
        )
        const headRow = table.querySelector<HTMLElement>('thead tr:not([aria-hidden="true"])') ?? undefined
        const sampleRow = rows[0] ?? (headRow && !headRow.querySelector('[colspan]') ? headRow : undefined)
        syncWatchedCells(sampleRow)
        const columnWidths = sampleRow
          ? [...sampleRow.children].map((cell) => Math.round(cell.getBoundingClientRect().width)).join(',')
          : ''
        const columnsChanged = lastColumnWidths !== '' && columnWidths !== '' && columnWidths !== lastColumnWidths
        const full = measureAll || mode !== lastMode || (lastWidth >= 0 && width !== lastWidth) || columnsChanged
        measureAll = false
        lastMode = mode
        lastWidth = width
        if (columnWidths !== '') lastColumnWidths = columnWidths
        const dirty = new Set(dirtyRows)
        dirtyRows.clear()
        const activeLines = !list || dedicated || generalCard
        const changes: [HTMLElement, string | undefined][] = []
        for (const row of rows) {
          if (!full && !dirty.has(row) && measuredRows.has(row)) continue
          const lines = activeLines ? undefined : String(listRowContentLines(row))
          measuredRows.add(row)
          if (row.dataset.listContentLines !== lines) changes.push([row, lines])
        }
        return () => {
          // Changing a native row's height before reading the next row forces
          // layout for the entire table. Read every row, then commit together.
          if (generalCard) {
            if (table.dataset.listDensityScope !== 'general') table.dataset.listDensityScope = 'general'
          } else if (table.dataset.listDensityScope) delete table.dataset.listDensityScope
          for (const [row, lines] of changes) {
            if (lines === undefined) delete row.dataset.listContentLines
            else row.dataset.listContentLines = lines
          }
        }
      })
    }
    const measureFull = () => {
      measureAll = true
      measure()
    }
    const mutations = new view.MutationObserver((records) => {
      for (const record of records) {
        const element = record.target instanceof HTMLElement ? record.target : record.target.parentElement
        if (element?.closest('tr[aria-hidden="true"], [data-tag-overflow-measure], [inert]')) continue
        const row = element?.closest<HTMLElement>('[data-shared-part="list-row"], tbody > tr')
        if (row) {
          dirtyRows.add(row)
          continue
        }
        if (record.type === 'childList' && element?.tagName === 'TBODY') {
          for (const added of record.addedNodes) {
            if (added instanceof HTMLElement && added.getAttribute('aria-hidden') !== 'true') dirtyRows.add(added)
          }
          continue
        }
        measureAll = true
      }
      if (measureAll || dirtyRows.size > 0) measure()
    })
    mutations.observe(table, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'data-table-presentation', 'data-table-density', 'data-density'] })
    sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      if (!entries?.length) {
        measureFull()
        return
      }
      if (entries.some((entry) => {
        if (entry.target !== table) return false
        const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect?.width
        return width === undefined || Math.round(width) !== lastWidth
      })) {
        measureFull()
        return
      }
      if (entries.some((entry) => entry.target !== table)) measure()
    })
    sizes?.observe(table)
    view.addEventListener('resize', measureFull)
    table.addEventListener('load', measureFull, true)
    const fonts = table.ownerDocument.fonts
    fonts?.addEventListener('loadingdone', measureFull)
    if (fonts && fonts.status !== 'loaded') void fonts.ready.then(() => { if (!disposed) measureFull() })
    measureFull()
    return () => { disposed = true; cancel?.(); cancel = null; mutations.disconnect(); sizes?.disconnect(); view.removeEventListener('resize', measureFull); table.removeEventListener('load', measureFull, true); fonts?.removeEventListener('loadingdone', measureFull) }
  }, [ref])
}
