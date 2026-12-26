import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import Button from '@/components/shared/button'
import styles from './musubot.module.css'
import { describePressed, pressableOf, type PressedElement } from './pressed-element'
import { PRESSABLE } from './surroundings'

interface Outline {
  left: number
  top: number
  width: number
  height: number
}

const SPREAD = 4

function outlineOf(element: Element): Outline {
  const { left, top, width, height } = element.getBoundingClientRect()
  return { left: left - SPREAD, top: top - SPREAD, width: width + SPREAD * 2, height: height + SPREAD * 2 }
}

/** その場所にある、下の画面の一番上の物。むすぼん自身（覆いと、その外側の枠）は飛ばす。 */
function screenElementAt(x: number, y: number): Element | null {
  return document.elementsFromPoint(x, y).find((element) => !element.closest('[data-musubot]')) ?? null
}

/** 送った先や、ほかの物の下に隠れていないか。 */
function isShown(element: Element): boolean {
  const { left, top, right, bottom } = element.getBoundingClientRect()
  const shown = screenElementAt((left + right) / 2, (top + bottom) / 2)
  return shown !== null && (element.contains(shown) || shown.contains(element))
}

/** いま見えている押せる物の囲み。外側の囲みと重なる中の物は省く。 */
function visibleOutlines(): Outline[] {
  return [...document.querySelectorAll(PRESSABLE)]
    .filter((element) => !element.closest('[data-musubot]') && !element.parentElement?.closest(PRESSABLE))
    .filter((element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect()
      return right > left && bottom > top && bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth
    })
    .filter(isShown)
    .map(outlineOf)
}

/** 2回続けて押した時の2回目が、覆いの消えた後の画面へ届かないようにする長さ。 */
const AFTER_PRESS_MS = 500
const PRESS_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click', 'dblclick', 'auxclick', 'contextmenu', 'keydown', 'keyup'] as const

/** 選び終わった直後の、続けて押した分をすべて捨てる。 */
function swallowPresses(): void {
  const swallow = (event: Event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const name of PRESS_EVENTS) window.addEventListener(name, swallow, { capture: true, passive: false })
  window.setTimeout(() => {
    for (const name of PRESS_EVENTS) window.removeEventListener(name, swallow, { capture: true })
  }, AFTER_PRESS_MS)
}

/** 縦に送れる一番近い箱。ページ全体は、ブラウザが自分で送る。 */
function scrollerOf(element: Element | null): Element | null {
  for (let box = element; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box
  }
  return null
}

/**
 * 画面のボタンを指して聞く。画面全体に透明な覆いを置き、押しても下のボタンが動かないようにする
 * （「送信する」などを指した時に、本当に送られては困るため）。
 */
export function PointOverlay({ onPressed, onCancel }: { onPressed: (pressed: PressedElement) => void; onCancel: () => void }) {
  const choose = useCallback((element: Element) => {
    swallowPresses()
    onPressed(describePressed(element))
  }, [onPressed])
  const leave = useCallback(() => {
    swallowPresses()
    onCancel()
  }, [onCancel])
  const cancel = useRef<HTMLButtonElement>(null)
  const [outlines, setOutlines] = useState<Outline[]>([])
  const [aimed, setAimed] = useState<Outline | null>(null)

  useEffect(() => {
    const redraw = () => {
      setOutlines(visibleOutlines())
      setAimed(null)
    }
    redraw()
    cancel.current?.focus({ preventScroll: true })
    window.addEventListener('scroll', redraw, { capture: true, passive: true })
    window.addEventListener('resize', redraw)
    return () => {
      window.removeEventListener('scroll', redraw, { capture: true })
      window.removeEventListener('resize', redraw)
    }
  }, [])

  useEffect(() => {
    // キーボードでも、押す代わりに説明を聞けるようにする。
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        onCancel()
        return
      }
      const element = event.target instanceof Element ? event.target : null
      if (event.key === 'Tab' || element?.closest('[data-musubot]')) return
      // 矢印でタブが変わる・文字が書き込まれる、も起きないようにする。
      event.stopImmediatePropagation()
      const pressable = pressableOf(element)
      if (!pressable) return
      if (!event.metaKey && !event.ctrlKey) event.preventDefault()
      if (event.key === 'Enter' || event.key === ' ') choose(pressable)
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [choose, onCancel])

  const aim = (event: PointerEvent) => {
    const element = pressableOf(screenElementAt(event.clientX, event.clientY))
    setAimed(element ? outlineOf(element) : null)
  }
  return (
    <div className={styles.pointing}>
      <div
        className={styles.cover}
        data-testid="musubot-cover"
        onPointerMove={aim}
        onClick={(event) => {
          const element = pressableOf(screenElementAt(event.clientX, event.clientY))
          if (element) choose(element)
        }}
        onWheel={(event) => {
          // 覆いの上でも、下の画面を送れるようにする。
          scrollerOf(screenElementAt(event.clientX, event.clientY))?.scrollBy({ top: event.deltaY })
        }}
      >
        {outlines.map((outline) => <span key={`${outline.left}:${outline.top}`} className={styles.outline} style={outline} />)}
        {aimed ? <span className={styles.aimed} style={aimed} /> : null}
      </div>
      <div className={styles.pointBar} role="status">
        <span>知りたいボタンを押してください</span>
        <Button ref={cancel} onClick={leave}>キャンセル</Button>
      </div>
    </div>
  )
}
