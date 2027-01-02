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

/** 姿ごとに場所を取る大きさ（右端・下端からの距離）。`home` は、丸窓から上と右へはみ出す「?」も含む。`small` は、小さくなって欠けずに立つ時の大きさ（右はしから）。`tucked` は、その場所も無くて右はしへ引っこんだ時に見えている幅。 */
const SHAPES: Record<Exclude<Shape, 'chat'>, { right: number; bottom: number; width: number; height: number; tucked: number; small?: { bottom: number; width: number; height: number } }> = {
  home: { right: 1, bottom: 17, width: 90, height: 83, tucked: 27, small: { bottom: 9, width: 50, height: 46 } },
  folded: { right: 12, bottom: 12, width: 264, height: 60, tucked: 56 },
  resting: { right: 0, bottom: 24, width: 40, height: 48, tucked: 20 },
}
/** 電話の「しまった印」は、指で押しやすいよう幅が広い。 */
const PHONE_RESTING = { ...SHAPES.resting, width: 56, tucked: 28 }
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
  /** どの高さにも場所が無い時の姿。`small` は小さくなって欠けずに立ち、`edge` は右はしへ引っこむ。 */
  tucked: false | 'small' | 'edge'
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

function measure(shape: Shape, floor: number, phone: boolean): Surroundings {
  const hidden = shouldHide()
  const height = window.innerHeight
  // 右の送り棒の幅を除く。
  const width = document.documentElement.clientWidth || window.innerWidth
  const toasts = boxesOf(TOAST)
  if (shape === 'chat') {
    const top = Math.min(height, ...toasts.map((box) => box.top))
    return { lift: toasts.length > 0 ? height - top - GAP : 0, tucked: false, hidden }
  }
  const size = phone && shape === 'resting' ? PHONE_RESTING : SHAPES[shape]
  const home: Box = { left: width - size.right - size.width, right: width - size.right, bottom: height - floor - size.bottom, top: height - floor - size.bottom - size.height }
  const near = boxesOf(PRESSABLE).filter((box) => box.right > home.left && box.bottom > home.top - HIGHEST_LIFT)
  const search = { highest: Math.min(HIGHEST_LIFT, height / 2), step: LIFT_STEP }
  // 送った後によけるのでは一瞬重なる。長いボタンが下を通る画面では、初めから右はしへ引っこむ。
  const passes = boxesOf(`${STACKED_ACTIONS} :is(${PRESSABLE})`).some((box) => box.left < home.right && box.right > home.left)
  const lift = passes ? null : findFreeLift(home, [...near, ...toasts], search)
  if (lift !== null) return { lift, tucked: false, hidden }
  if (size.small) {
    const bottom = height - floor - size.small.bottom
    const small: Box = { left: width - size.small.width, right: width, bottom, top: bottom - size.small.height }
    const smallLift = findFreeLift(small, [...near, ...toasts], search)
    if (smallLift !== null) return { lift: smallLift, tucked: 'small', hidden }
  }
  const edge: Box = { ...home, left: width - size.tucked, right: width }
  const edgeLift = findFreeLift(edge, [...near, ...toasts], search)
  return { lift: edgeLift ?? 0, tucked: 'edge', hidden: hidden || edgeLift === null }
}

/**
 * 画面が動いた・中身が変わった後に、居場所を測り直す。`floor` は、下のタブなどが使う高さ。電話の下の安全域は、置き場所の余白から実際の値を読んで足す。
 * よけ終わるまでは `host` に印（data-moving）を付け、下になった押す物をそのまま押せるようにする。
 */
export function useSurroundings({ active, shape, phone, floor, host, onChange }: { active: boolean; shape: Shape; phone: boolean; floor: number; host: RefObject<HTMLElement | null>; onChange: () => void }): Surroundings & { ready: boolean } {
  const [state, setState] = useState<Surroundings>(() => ({ lift: 0, tucked: false, hidden: shouldHide() }))
  const [ready, setReady] = useState(false)
  const notify = useRef(onChange)
  useEffect(() => { notify.current = onChange })
  const safeArea = useRef(0)
  const shown = useRef(state)
  const update = useCallback(() => {
    // 隠れている間は読めないので、最後に読めた値を使う。
    if (host.current) safeArea.current = Number.parseFloat(getComputedStyle(host.current).paddingBottom) || 0
    const next = measure(shape, floor + safeArea.current, phone)
    const last = shown.current
    const moved = last.lift !== next.lift || last.tucked !== next.tucked || last.hidden !== next.hidden
    if (moved) {
      shown.current = next
      setState(next)
    }
    setReady(true)
    notify.current()
    return moved
  }, [shape, floor, phone, host])
  // 隠れていた物が出てきたら、安全域を読んで測り直す。
  useEffect(() => { if (active && !state.hidden) update() }, [active, state.hidden, update])
  useEffect(() => {
    if (!active) return
    let timer = 0
    let arriving = 0
    let passing = 0
    let pressing = false
    // むすぼんを押している間に付けると、離した時に押したことにならない。
    const mark = () => { if (!pressing) host.current?.setAttribute('data-moving', '') }
    const move = () => { if (update()) mark() }
    const later = () => {
      window.clearTimeout(timer)
      window.clearTimeout(arriving)
      // 送っている間も一定の間隔でよけ、重なって見える時間を短くする。
      if (!passing) passing = window.setTimeout(() => { passing = 0; move() }, PASSING_MS)
      timer = window.setTimeout(() => {
        move()
        arriving = window.setTimeout(() => host.current?.removeAttribute('data-moving'), MOVE_MS)
      }, SETTLE_MS)
    }
    update()
    const observer = new MutationObserver((records) => {
      if (records.some((record) => !(record.target instanceof Element && record.target.closest(OWN)))) {
        // 居場所は落ち着いてから測るが、隠れるのは待たない。
        if (shouldHide() && !shown.current.hidden) {
          shown.current = { ...shown.current, hidden: true }
          setState(shown.current)
        }
        later()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: OPENING_MARKS })
    // 開く動きの途中で測ると場所がずれるので、動き終わりにも測り直す。
    const onMoved = (event: TransitionEvent) => {
      if (MOVING.has(event.propertyName) && !(event.target instanceof Element && event.target.closest(OWN))) later()
    }
    const onPress = (event: Event) => { pressing = event.target instanceof Element && event.target.closest(OWN) !== null }
    const onRelease = () => window.setTimeout(() => { pressing = false })
    window.addEventListener('pointerdown', onPress, { capture: true })
    window.addEventListener('pointerup', onRelease, { capture: true })
    window.addEventListener('pointercancel', onRelease, { capture: true })
    window.addEventListener('transitionend', onMoved)
    // 送ると、下の物が次々に替わる。中身が変わっただけの時は、場所が変わる時まで付けない（読み込み中も押せるように）。
    const onScroll = () => { mark(); later() }
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    window.addEventListener('resize', later)
    const element = host.current
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(arriving)
      window.clearTimeout(passing)
      element?.removeAttribute('data-moving')
      observer.disconnect()
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', later)
      window.removeEventListener('transitionend', onMoved)
      window.removeEventListener('pointerdown', onPress, { capture: true })
      window.removeEventListener('pointerup', onRelease, { capture: true })
      window.removeEventListener('pointercancel', onRelease, { capture: true })
    }
  }, [active, update, host])
  return { ...state, ready }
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
