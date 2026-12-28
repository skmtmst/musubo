'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import TooltipBubble from './tooltip-bubble'

/** 名前の吹き出しを出す相手。文字を持たず aria-label だけで名前を伝える押せるもの。 */
const TARGET = 'button[aria-label], a[href][aria-label], [role="button"][aria-label]'
const HOVER_DELAY_MS = 400
export const RELOADING_DISABLED_REASON = '最新の状態を読み込んでいます'
const RELOADING_BUSY_TEXT = /読み込|読み直|再読込|更新中|再確認|確かめて/
const SAVING_BUSY_TEXT = /保存|送信|削除|作成|登録|公開|承認|差し戻|取り消|実行|やり直|戻して/

/** 見える文字を持たない（印だけの）押せるものか。 */
export function isIconOnlyAction(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement) || el.closest('[data-no-name-tip]')) return false
  if (!el.getAttribute('aria-label')?.trim()) return false
  return !(el.textContent ?? '').trim()
}

function enclosingReloadScope(el: HTMLElement): HTMLElement {
  return el.closest<HTMLElement>('[role="dialog"], [role="alertdialog"], [data-page-template], main') ?? document.body
}

/** 読み直し中で一時的に灰色（disabled）になっているボタンの理由を返す。 */
export function reloadingDisabledReasonOf(el: Element): string | null {
  if (!(el instanceof HTMLButtonElement) || !el.disabled || el.closest('[data-no-name-tip]')) return null
  if (el.getAttribute('aria-busy') === 'true') return null
  if (el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-permission-locked')) return null
  if (el.getAttribute('aria-description')?.trim()) return null

  const scope = enclosingReloadScope(el)
  const busyButtons = [...scope.querySelectorAll<HTMLButtonElement>('button[aria-busy="true"]')].filter((btn) => btn !== el)
  if (busyButtons.some((btn) => btn.closest('[data-save-conflict]') || RELOADING_BUSY_TEXT.test(`${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`))) {
    return RELOADING_DISABLED_REASON
  }
  if (busyButtons.some((btn) => SAVING_BUSY_TEXT.test(`${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`))) {
    return null
  }
  const busyContainer = el.closest('[aria-busy="true"]:not(button)')
  if (busyContainer && scope.contains(busyContainer)) {
    return RELOADING_DISABLED_REASON
  }
  return null
}

function tipTextOf(el: HTMLElement): string | null {
  const reloadingReason = reloadingDisabledReasonOf(el)
  if (reloadingReason) return reloadingReason
  if (!el.matches(':disabled, [aria-disabled="true"]') && isIconOnlyAction(el)) {
    return el.getAttribute('aria-label')?.trim() || null
  }
  return null
}

function findDisabledReloadButtonAtPoint(host: Element | null, clientX: number, clientY: number): HTMLButtonElement | null {
  if (!host) return null
  const direct = host.closest('button:disabled')
  if (direct instanceof HTMLButtonElement && reloadingDisabledReasonOf(direct)) return direct
  const root = host.closest('[role="dialog"], [role="alertdialog"], [data-page-template], main') ?? host
  for (const btn of root.querySelectorAll<HTMLButtonElement>('button:disabled')) {
    const rect = btn.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0 && clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
      if (reloadingDisabledReasonOf(btn)) return btn
    }
  }
  return null
}

/**
 * アイコンだけのボタンの名前と、読み直し中に一時的に灰色（disabled）になっているボタンの理由を共通の吹き出しで出す。
 * 画面ごとに吹き出しを書かず、全画面で1つだけ置く（ToastHost と同じ置き方）。
 * 指を乗せて 0.4 秒、またはキーボードで移った時に出し、離す・押す・Esc・送ると消す。
 */
export default function NameTipHost() {
  const id = useId()
  const [tip, setTip] = useState<{ text: string; left: number; top: number; below: boolean } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const current = useRef<HTMLElement | null>(null)
  const savedTitle = useRef<string | null>(null)
  const observer = useRef<MutationObserver | null>(null)

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    observer.current?.disconnect()
    observer.current = null
    const el = current.current
    if (el) {
      if (savedTitle.current !== null && !el.hasAttribute('title') && !el.closest('[data-no-name-tip]') && !el.hasAttribute('data-permission-locked') && el.getAttribute('aria-disabled') !== 'true') {
        el.setAttribute('title', savedTitle.current)
      }
      if (el.getAttribute('aria-describedby') === id) el.removeAttribute('aria-describedby')
    }
    current.current = null
    savedTitle.current = null
    setTip(null)
  }, [id])

  const show = useCallback((el: HTMLElement) => {
    const text = el.isConnected ? tipTextOf(el) : null
    if (!text) return
    const rect = el.getBoundingClientRect()
    const css = getComputedStyle(document.documentElement)
    const edge = Number.parseFloat(css.getPropertyValue('--polish-space-row')) || 8
    const width = Number.parseFloat(css.getPropertyValue('--polish-tooltip-width')) || 288
    const gap = Number.parseFloat(css.getPropertyValue('--polish-tooltip-gap')) || 8
    const below = rect.top < 48
    // 同じ名前の title があるとブラウザの吹き出しが重なるので、出している間だけ外す。
    const title = el.getAttribute('title')
    if (title !== null) { savedTitle.current = title; el.removeAttribute('title') }
    if (!el.getAttribute('aria-describedby')) el.setAttribute('aria-describedby', id)
    setTip({ text, left: Math.max(edge, Math.min(rect.left, window.innerWidth - width - edge)), top: below ? rect.bottom + gap : rect.top - gap, below })
  }, [id])

  useEffect(() => {
    const iconTarget = (event: Event) => {
      const el = (event.target as Element | null)?.closest?.(TARGET)
      return el && isIconOnlyAction(el) && !el.matches(':disabled, [aria-disabled="true"]') ? el : null
    }
    const reloadTarget = (event: Event) => {
      const el = (event.target as Element | null)?.closest?.('button:disabled')
      return el instanceof HTMLButtonElement && reloadingDisabledReasonOf(el) ? el : null
    }
    const begin = (el: HTMLElement, delay: number) => {
      if (current.current === el) return
      hide()
      const expected = tipTextOf(el)
      if (!expected) return
      current.current = el
      observer.current = new MutationObserver(() => {
        if (current.current === el && tipTextOf(el) !== expected) hide()
      })
      if (el instanceof HTMLButtonElement && el.disabled) {
        observer.current.observe(enclosingReloadScope(el), {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['data-no-name-tip', 'aria-label', 'aria-disabled', 'disabled', 'aria-busy', 'aria-description'],
        })
      } else {
        for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
          observer.current.observe(parent, { attributes: true, attributeFilter: ['data-no-name-tip', 'aria-label', 'aria-disabled', 'disabled'] })
        }
      }
      timer.current = setTimeout(() => show(el), delay)
    }
    const over = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const el = iconTarget(event) ?? reloadTarget(event)
      if (el) begin(el, HOVER_DELAY_MS)
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const active = current.current
      if (active instanceof HTMLButtonElement && active.disabled) {
        const rect = active.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) {
          hide()
        } else {
          return
        }
      }
      if (!current.current) {
        const hit = findDisabledReloadButtonAtPoint(event.target instanceof Element ? event.target : null, event.clientX, event.clientY)
        if (hit) begin(hit, HOVER_DELAY_MS)
      }
    }
    const out = (event: PointerEvent) => {
      const el = current.current
      if (!el) return
      if (el instanceof HTMLButtonElement && el.disabled) {
        const rect = el.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0 && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom && event.relatedTarget !== null) {
          return
        }
      }
      if (!el.contains(event.relatedTarget as Node | null)) hide()
    }
    const focusIn = (event: FocusEvent) => {
      const el = iconTarget(event)
      let keyboard = false
      try { keyboard = Boolean(el?.matches(':focus-visible')) } catch { keyboard = false }
      if (el && keyboard) begin(el, 0)
    }
    const focusOut = (event: FocusEvent) => { if (current.current && event.target === current.current) hide() }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && current.current) hide() }
    document.addEventListener('pointerover', over)
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerout', out)
    document.addEventListener('pointerdown', hide, true)
    document.addEventListener('focusin', focusIn)
    document.addEventListener('focusout', focusOut)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('pointerover', over)
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerout', out)
      document.removeEventListener('pointerdown', hide, true)
      document.removeEventListener('focusin', focusIn)
      document.removeEventListener('focusout', focusOut)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
      hide()
    }
  }, [hide, show])

  return tip ? <TooltipBubble id={id} text={tip.text} left={tip.left} top={tip.top} below={tip.below} /> : null
}
