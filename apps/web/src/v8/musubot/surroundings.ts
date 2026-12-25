import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { findFreeLift, type Box } from './placement'
import { isRichMessageOpen } from './screens'

/** 押せる物・書き込む物。むすぼんが上に乗ってはいけない相手。 */
export const PRESSABLE = [
  'button', 'a[href]', 'input', 'select', 'textarea', 'summary',
  ...['button', 'tab', 'switch', 'checkbox', 'menuitem', 'link'].map((role) => `[role="${role}"]`),
].join(', ')
/** 縦に並んだ、横に長い操作のボタン。送ると下を通るので、画面の外にある間もよける。 */
const STACKED_ACTIONS = '[data-detail-actions][data-action-layout="stacked"]'
const GUIDE = '[role="region"][aria-label="はじめの設定ガイド"]'
const TOAST = '[data-toast]:not([data-closing])'
const OWN = '[data-musubot]'

/** 出ている姿。会話の窓だけは大きいので、押す物はよけず、お知らせだけをよける。 */
export type Shape = 'home' | 'folded' | 'resting' | 'chat'

/** 姿ごとに場所を取る大きさ（右端・下端からの距離）。`tucked` は、右はしへ引っこんだ時に見えている幅。 */
const SHAPES: Record<Exclude<Shape, 'chat'>, { right: number; bottom: number; width: number; height: number; tucked: number }> = {
  home: { right: 9, bottom: 17, width: 82, height: 82, tucked: 27 },
  folded: { right: 12, bottom: 12, width: 264, height: 60, tucked: 56 },
  resting: { right: 0, bottom: 24, width: 40, height: 48, tucked: 20 },
}
const LIFT_STEP = 8
const HIGHEST_LIFT = 320
const GAP = 8
const SETTLE_MS = 160
const PASSING_MS = 80
/** 上へよける動きが終わるまでの時間（--motion-base より少し長く）。 */
const MOVE_MS = 260
/** 中身を増やさずに、欄や窓が開いた・閉じたことを表す印。 */
const OPENING_MARKS = ['hidden', 'open', 'aria-expanded', 'aria-selected', 'aria-hidden', 'data-open', 'data-state']
const MOVING = new Set(['transform', 'translate', 'width', 'height', 'max-height', 'bottom', 'top', 'right', 'left', 'visibility', 'opacity'])

export interface Surroundings {
  /** 押す物やお知らせに重ならないよう、上へずらす量。 */
  lift: number
  /** どの高さにも場所が無いので、右はしへ引っこむ。 */
  tucked: boolean
  /** はじめの設定ガイドか、リッチメッセージの画面が出ている。または、どこに置いても押す物に重なる。むすぼんは隠れる。 */
  hidden: boolean
}

function shouldHide(): boolean {
  return document.querySelector(GUIDE) !== null || isRichMessageOpen()
}

function boxOf(element: Element): Box | null {
  const { left, top, right, bottom } = element.getBoundingClientRect()
  return right > left && bottom > top ? { left, top, right, bottom } : null
}

function boxesOf(selector: string): Box[] {
  return [...document.querySelectorAll(selector)]
    .filter((element) => !element.closest(OWN))
    .map(boxOf)
    .filter((box): box is Box => box !== null)
}

function measure(shape: Shape, floor: number): Surroundings {
  const hidden = shouldHide()
  const height = window.innerHeight
  // 右の送り棒の幅を除く。
  const width = document.documentElement.clientWidth || window.innerWidth
  const toasts = boxesOf(TOAST)
  if (shape === 'chat') {
    const top = Math.min(height, ...toasts.map((box) => box.top))
    return { lift: toasts.length > 0 ? height - top - GAP : 0, tucked: false, hidden }
  }
  const size = SHAPES[shape]
  const home: Box = { left: width - size.right - size.width, right: width - size.right, bottom: height - floor - size.bottom, top: height - floor - size.bottom - size.height }
  const near = boxesOf(PRESSABLE).filter((box) => box.right > home.left && box.bottom > home.top - HIGHEST_LIFT)
  const search = { highest: Math.min(HIGHEST_LIFT, height / 2), step: LIFT_STEP }
  // 送った後によけるのでは一瞬重なる。長いボタンが下を通る画面では、初めから右はしへ引っこむ。
  const passes = boxesOf(`${STACKED_ACTIONS} :is(${PRESSABLE})`).some((box) => box.left < home.right && box.right > home.left)
  const lift = passes ? null : findFreeLift(home, [...near, ...toasts], search)
  if (lift !== null) return { lift, tucked: false, hidden }
  const edge: Box = { ...home, left: width - size.tucked, right: width }
  const edgeLift = findFreeLift(edge, [...near, ...toasts], search)
  return { lift: edgeLift ?? 0, tucked: true, hidden: hidden || edgeLift === null }
}

/**
 * 画面が動いた・中身が変わった後に、居場所を測り直す。`floor` は、下のタブなどが使う高さ。
 * よけ終わるまでは `host` に印（data-moving）を付け、下になった押す物をそのまま押せるようにする。
 */
export function useSurroundings({ active, shape, floor, host, onChange }: { active: boolean; shape: Shape; floor: number; host: RefObject<HTMLElement | null>; onChange: () => void }): Surroundings {
  const [state, setState] = useState<Surroundings>(() => ({ lift: 0, tucked: false, hidden: shouldHide() }))
  const notify = useRef(onChange)
  useEffect(() => { notify.current = onChange })
  const update = useCallback(() => {
    const next = measure(shape, floor)
    setState((current) => current.lift === next.lift && current.tucked === next.tucked && current.hidden === next.hidden ? current : next)
    notify.current()
  }, [shape, floor])
  useEffect(() => {
    if (!active) return
    let timer = 0
    let arriving = 0
    let passing = 0
    const later = () => {
      host.current?.setAttribute('data-moving', '')
      window.clearTimeout(timer)
      window.clearTimeout(arriving)
      // 送っている間も一定の間隔でよけ、重なって見える時間を短くする。
      if (!passing) passing = window.setTimeout(() => { passing = 0; update() }, PASSING_MS)
      timer = window.setTimeout(() => {
        update()
        arriving = window.setTimeout(() => host.current?.removeAttribute('data-moving'), MOVE_MS)
      }, SETTLE_MS)
    }
    update()
    const observer = new MutationObserver((records) => {
      if (records.some((record) => !(record.target instanceof Element && record.target.closest(OWN)))) {
        // 居場所は落ち着いてから測るが、隠れるのは待たない。
        if (shouldHide()) setState((current) => current.hidden ? current : { ...current, hidden: true })
        later()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: OPENING_MARKS })
    // 開く動きの途中で測ると場所がずれるので、動き終わりにも測り直す。
    const onMoved = (event: TransitionEvent) => {
      if (MOVING.has(event.propertyName) && !(event.target instanceof Element && event.target.closest(OWN))) later()
    }
    window.addEventListener('transitionend', onMoved)
    window.addEventListener('scroll', later, { capture: true, passive: true })
    window.addEventListener('resize', later)
    const element = host.current
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(arriving)
      window.clearTimeout(passing)
      element?.removeAttribute('data-moving')
      observer.disconnect()
      window.removeEventListener('scroll', later, { capture: true })
      window.removeEventListener('resize', later)
      window.removeEventListener('transitionend', onMoved)
    }
  }, [active, update, host])
  return state
}

const STROLL_MIN_WIDTH = 1024
const STROLL = { height: 110, width: 175, wideWidth: 330, step: 28 }

function hasOwnText(element: Element): boolean {
  return [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()))
}

/** 丸窓の外へ出て歩いてよいか。足元に文字・画像・押す物が1つも無い時だけ。 */
export function hasRoomToStroll(wide: boolean): boolean {
  if (window.innerWidth < STROLL_MIN_WIDTH || typeof document.elementFromPoint !== 'function') return false
  if (document.querySelector(`${TOAST}, ${GUIDE}`) || document.querySelector('[aria-modal="true"]')) return false
  const right = window.innerWidth - 1
  const bottom = window.innerHeight - 1
  for (let x = right; x > right - (wide ? STROLL.wideWidth : STROLL.width); x -= STROLL.step) {
    for (let y = bottom; y > bottom - STROLL.height; y -= STROLL.step) {
      const element = document.elementFromPoint(x, y)
      if (!element || element.closest(OWN)) continue
      if (element.closest(PRESSABLE) || element.matches('img, svg, svg *, canvas, video') || hasOwnText(element)) return false
    }
  }
  return true
}
