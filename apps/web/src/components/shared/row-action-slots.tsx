'use client'

import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import styles from './row-action-slots.module.css'

type GroupWatch = { users: number; refresh: () => void; stop: () => void }
const groups = new WeakMap<Element, GroupWatch>()
function watchGroup(group: Element): GroupWatch {
  const previous = groups.get(group)
  if (previous) { previous.users += 1; previous.refresh(); return previous }
  let frame = 0
  let disposed = false
  const measure = () => {
    if (disposed) return
    const widths: number[] = []
    for (const slot of group.querySelectorAll<HTMLElement>('[data-row-action-slot]')) {
      if (slot.closest('table, [role="table"]') !== group) continue
      const index = Number(slot.dataset.rowActionSlot)
      const children = Array.from(slot.children)
      const width = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0)
        + Math.max(0, children.length - 1) * (parseFloat(getComputedStyle(slot).columnGap) || 0)
      widths[index] = Math.max(widths[index] ?? 0, width)
    }
    let hasPrevious = false
    widths.forEach((width, index) => {
      const name = `--row-action-slot-${index}`, value = `${Math.ceil(width)}px`
      const target = group as HTMLElement
      if (target.style.getPropertyValue(name) !== value) target.style.setProperty(name, value)
      const gap = width > 0 && hasPrevious ? 'var(--space-8)' : '0px'
      const before = `--row-action-before-${index}`, track = `--row-action-track-${index}`
      if (target.style.getPropertyValue(before) !== gap) target.style.setProperty(before, gap)
      const trackValue = `calc(${value} + ${gap})`
      if (target.style.getPropertyValue(track) !== trackValue) target.style.setProperty(track, trackValue)
      if (width > 0) hasPrevious = true
    })
  }
  const refresh = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure) }
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh)
  observer?.observe(group)
  const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(refresh)
  mutations?.observe(group, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] })
  const watch: GroupWatch = { users: 1, refresh, stop: () => { disposed = true; cancelAnimationFrame(frame); observer?.disconnect(); mutations?.disconnect(); groups.delete(group) } }
  groups.set(group, watch)
  measure()
  void document.fonts?.ready.then(() => { if (!disposed) refresh() })
  return watch
}

/** 同じ表の同じ操作は、欠けた行でも場所を保つ。空の場所に押し口は作らない。 */
export default function RowActionSlots({ slots }: { slots: ReactNode[] }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const group = ref.current?.closest('table, [role="table"]')
    if (!group) return
    const watch = watchGroup(group)
    return () => { watch.users -= 1; if (!watch.users) watch.stop(); else watch.refresh() }
  }, [])
  return <span ref={ref} className={styles.slots} data-row-action-slots style={{ gridTemplateColumns: slots.map((_, index) => `var(--row-action-track-${index}, max-content)`).join(' ') } as CSSProperties}>
    {slots.map((slot, index) => <span key={index} className={styles.slot} data-row-action-slot={index} style={{ paddingInlineStart: `var(--row-action-before-${index}, 0px)` }}>{slot}</span>)}
  </span>
}
