import { INK } from './design'
import { frame } from './frame'
import type { PartAttributes } from './frame-types'
import { characterMarkup } from './markup'
import type { Pose } from './pose'
import { layerFor, norenPaths, placeAt, shadowFor, windowMarkup, type WindowLayer } from './scene'

/** 同じ画面に何体いても、切り抜きの id がぶつからないようにする通し番号。 */
let lastId = 0
const nextId = () => `musubot-${++lastId}`

/** 前と同じ値は書かない。毎コマ全部を書き直すと、動いていない部品まで描き直しになるため。 */
class PartWriter {
  private readonly written = new Map<string, string>()

  constructor(private readonly element: Element) {}

  write(attributes: PartAttributes) {
    for (const [name, raw] of Object.entries(attributes)) {
      const value = String(raw)
      if (this.written.get(name) === value) continue
      this.written.set(name, value)
      this.element.setAttribute(name, value)
    }
  }
}

function createGroup(parent: Element, markup: string) {
  const group = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g')
  group.innerHTML = markup
  parent.appendChild(group)
  return group
}

/** 画面の中のむすぼん1体。姿勢を渡すと、その形に描き替える。 */
export class Puppet {
  readonly element: SVGGElement
  private readonly parts = new Map<string, PartWriter>()
  private readonly placement: PartWriter

  constructor(parent: Element) {
    this.element = createGroup(parent, characterMarkup(nextId()))
    this.placement = new PartWriter(this.element)
    for (const part of this.element.querySelectorAll('[data-part]')) {
      this.parts.set(part.getAttribute('data-part') ?? '', new PartWriter(part))
    }
  }

  draw(pose: Pose, transform: string) {
    for (const [name, attributes] of Object.entries(frame(pose))) {
      this.parts.get(name)?.write(attributes)
    }
    this.placement.write({ transform })
  }
}

/** 右下の丸窓と、その中と外を行き来するむすぼん。 */
export class WindowStage {
  readonly puppet: Puppet
  private readonly layers = new Map<WindowLayer, Element>()
  private readonly noren: PartWriter[]
  private readonly shadow: PartWriter

  constructor(private readonly svg: SVGSVGElement) {
    svg.innerHTML = windowMarkup(nextId())
    for (const name of ['behind', 'inside', 'outside'] as const) {
      const layer = svg.querySelector(`[data-layer="${name}"]`)
      if (layer) this.layers.set(name, layer)
    }
    this.noren = Array.from(svg.querySelectorAll('[data-noren]'), (sheet) => new PartWriter(sheet))
    this.puppet = new Puppet(this.layers.get('inside') ?? svg)
    const shadow = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'ellipse')
    shadow.setAttribute('cy', '2')
    shadow.setAttribute('fill', INK)
    this.puppet.element.prepend(shadow)
    this.shadow = new PartWriter(shadow)
  }

  draw(pose: Pose, x: number, z: number, norenSwing: readonly number[]) {
    const { element } = this.puppet
    const layer = this.layers.get(layerFor(z))
    if (layer && element.parentNode !== layer) layer.appendChild(element)
    this.puppet.draw(pose, placeAt(x, z))
    this.shadow.write(shadowFor(pose.y))
    norenPaths(norenSwing).forEach((d, index) => this.noren[index]?.write({ d }))
  }

  destroy() {
    this.svg.replaceChildren()
  }
}

/** 会話の窓の上の足場に立つむすぼん。 */
export class StandStage {
  readonly puppet: Puppet

  constructor(private readonly svg: SVGSVGElement) {
    svg.replaceChildren()
    this.puppet = new Puppet(svg)
  }

  draw(pose: Pose, transform: string) {
    this.puppet.draw(pose, transform)
  }

  destroy() {
    this.svg.replaceChildren()
  }
}

/** 画面に入った時にはもう動いているように、端より少し外から動かし始める。 */
const VISIBLE_MARGIN = '40px'
/** 描く間隔の下限。常に出ている物なので、画面の書きかえは1秒に30回までにする。 */
const FRAME_MS = 1000 / 30
/** 画面の更新の時刻は少しゆれるので、その分は早く来ても描く。 */
const FRAME_SLACK_MS = 4

/**
 * 動かす時計。見えていない間・別のタブの間・動きを減らす設定の間は止める。
 * onTick へは進んだ秒数を渡す。0 の時は、進めずに描き直すだけ。
 */
export class StageClock {
  private frameId: number | null = null
  private lastTime: number | null = null
  private onScreen: boolean
  private readonly motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  private readonly observer: IntersectionObserver | null

  constructor(
    target: Element,
    private readonly onTick: (seconds: number) => void,
  ) {
    const canObserve = 'IntersectionObserver' in window
    this.onScreen = !canObserve
    this.observer = canObserve
      ? new IntersectionObserver(this.handleIntersection, { rootMargin: VISIBLE_MARGIN })
      : null
    this.observer?.observe(target)
    this.motion.addEventListener('change', this.handleMotionChange)
    document.addEventListener('visibilitychange', this.update)
  }

  /** 動きを減らす設定か。 */
  get isStill() {
    return this.motion.matches
  }

  start() {
    this.onTick(0)
    this.update()
  }

  destroy() {
    this.observer?.disconnect()
    this.motion.removeEventListener('change', this.handleMotionChange)
    document.removeEventListener('visibilitychange', this.update)
    this.stop()
  }

  private readonly handleIntersection = (entries: IntersectionObserverEntry[]) => {
    this.onScreen = entries[entries.length - 1].isIntersecting
    this.update()
  }

  private readonly handleMotionChange = () => {
    this.onTick(0)
    this.update()
  }

  private readonly update = () => {
    const shouldRun = this.onScreen && !document.hidden && !this.isStill
    if (!shouldRun) this.stop()
    else if (this.frameId === null) this.frameId = requestAnimationFrame(this.advance)
  }

  private stop() {
    if (this.frameId !== null) cancelAnimationFrame(this.frameId)
    this.frameId = null
    this.lastTime = null
  }

  private readonly advance = (now: number) => {
    this.frameId = requestAnimationFrame(this.advance)
    if (this.lastTime !== null && now - this.lastTime < FRAME_MS - FRAME_SLACK_MS) return
    const seconds = this.lastTime === null ? 0 : (now - this.lastTime) / 1000
    this.lastTime = now
    this.onTick(Math.min(0.05, seconds))
  }
}

/** 近くで動く指やカーソルの向きを知らせる。戻り値で聞くのをやめる。 */
export function followPointer(
  target: Element,
  reach: number,
  onMove: (x: number, y: number) => void,
) {
  const handleMove = (event: PointerEvent) => {
    const box = target.getBoundingClientRect()
    if (!box.width) return
    const dx = event.clientX - box.left - box.width / 2
    const dy = event.clientY - box.top - box.height * 0.4
    if (Math.hypot(dx, dy) < reach) onMove(dx / 150, dy / 150)
  }
  window.addEventListener('pointermove', handleMove, { passive: true })
  return () => window.removeEventListener('pointermove', handleMove)
}
