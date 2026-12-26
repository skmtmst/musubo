// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCornerCharacter, createStandCharacter } from './index'

const SVG = 'http://www.w3.org/2000/svg'
const FRAME_MS = 50

let frames: Map<number, FrameRequestCallback>
let now: number
let reduced: boolean
let motionListeners: Set<() => void>
let observers: Set<FakeObserver>
let created: { destroy(): void }[]

class FakeObserver {
  constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}

  observe() {
    observers.add(this)
    this.show(true)
  }

  disconnect() {
    observers.delete(this)
  }

  show(isIntersecting: boolean) {
    this.report([{ isIntersecting }])
  }
}

beforeEach(() => {
  let frameId = 0
  frames = new Map()
  now = 0
  reduced = false
  motionListeners = new Set()
  observers = new Set()
  created = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback)
    return frameId
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('IntersectionObserver', FakeObserver)
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return reduced
    },
    addEventListener: (_: string, listener: () => void) => motionListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => motionListeners.delete(listener),
  }))
})

afterEach(() => {
  for (const character of created) character.destroy()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function createSvg() {
  const svg = document.createElementNS(SVG, 'svg') as SVGSVGElement
  document.body.append(svg)
  return svg
}

/** 毎回同じ結果になる乱数。 */
function seededRandom(seed: number) {
  let state = seed
  return () => {
    state = (state * 48271) % 2147483647
    return state / 2147483647
  }
}

function play(seconds: number, eachFrame: () => void = () => {}) {
  for (let elapsed = 0; elapsed < seconds * 1000; elapsed += FRAME_MS) {
    now += FRAME_MS
    const due = [...frames.values()]
    frames.clear()
    for (const callback of due) callback(now)
    eachFrame()
  }
}

function setReduced(value: boolean) {
  reduced = value
  for (const listener of motionListeners) listener()
}

const isOutside = (svg: Element) => svg.querySelector('[data-layer="outside"] g') !== null
const picture = (svg: Element) => svg.innerHTML

function countOutsideFrames(svg: Element, seconds: number) {
  let outsideFrames = 0
  play(seconds, () => {
    if (isOutside(svg)) outsideFrames++
  })
  return outsideFrames
}

function playUntilOutside(svg: Element) {
  for (let second = 0; second < 60 && !isOutside(svg); second++) play(1)
  expect(isOutside(svg)).toBe(true)
}

function track<T extends { destroy(): void }>(character: T) {
  created.push(character)
  return character
}

const cornerOf = (svg: SVGSVGElement, canStepOut = () => true) =>
  track(createCornerCharacter(svg, { canStepOut, random: seededRandom(7) }))

const standOf = (svg: SVGSVGElement) =>
  track(createStandCharacter(svg, { random: seededRandom(3) }))

describe('右下のむすぼん', () => {
  it('場所があれば外へ出て、また丸窓へ戻る', () => {
    const svg = createSvg()
    cornerOf(svg)
    let wentOut = false
    let cameBack = false
    play(90, () => {
      if (isOutside(svg)) wentOut = true
      else if (wentOut) cameBack = true
    })
    expect(wentOut).toBe(true)
    expect(cameBack).toBe(true)
  })

  it('場所が無ければ外へ出ない', () => {
    const svg = createSvg()
    cornerOf(svg, () => false)
    expect(countOutsideFrames(svg, 120)).toBe(0)
  })

  it('外にいる間に場所が無くなったら、丸窓へ戻る', () => {
    const svg = createSvg()
    let hasRoom = true
    const corner = cornerOf(svg, () => hasRoom)
    playUntilOutside(svg)
    hasRoom = false
    corner.recheck()
    play(8)
    expect(countOutsideFrames(svg, 60)).toBe(0)
  })

  it('会話の窓が開いている間は外へ出ず、閉じたらのれんの奥から戻る', () => {
    const svg = createSvg()
    const corner = cornerOf(svg)
    corner.setOpen(true)
    expect(countOutsideFrames(svg, 120)).toBe(0)
    corner.setOpen(false)
    const sizeOf = () =>
      Number(
        /scale\(([\d.]+)/.exec(
          svg.querySelector('[data-layer] > g')?.getAttribute('transform') ?? '',
        )?.[1],
      )
    play(0.04)
    const farSize = sizeOf()
    play(4)
    expect(sizeOf()).toBeGreaterThan(farSize)
  })

  it('入力中は外へ出ず、跳んだり転がったりしない', () => {
    const svg = createSvg()
    const corner = cornerOf(svg)
    corner.setBusy(true)
    let bigMoveFrames = 0
    play(120, () => {
      const legsHidden =
        svg.querySelector('[data-part="legLeft"]')?.getAttribute('display') === 'none'
      if (isOutside(svg) || legsHidden) bigMoveFrames++
    })
    expect(bigMoveFrames).toBe(0)
  })

  it('外にいる間に入力が始まったら、丸窓へ戻る', () => {
    const svg = createSvg()
    const corner = cornerOf(svg)
    playUntilOutside(svg)
    corner.setBusy(true)
    play(10)
    expect(countOutsideFrames(svg, 60)).toBe(0)
  })
})

describe('会話の窓の上のむすぼん', () => {
  it('呼ばれると下からせり上がる', () => {
    const svg = createSvg()
    const stand = standOf(svg)
    const depth = () =>
      Number(
        /translate\(95 ([\d.]+)/.exec(svg.firstElementChild?.getAttribute('transform') ?? '')?.[1],
      )
    play(1)
    expect(depth()).toBe(256)
    stand.rise()
    play(3)
    expect(depth()).toBeCloseTo(126, 0)
  })
})

const characters = [
  ['右下', (svg: SVGSVGElement) => cornerOf(svg)],
  ['会話の窓の上', standOf],
] as const

describe.each(characters)('%s の時計', (_, create) => {
  it('動きを減らす設定では、時計を動かさず静かな姿を描く', () => {
    reduced = true
    const svg = createSvg()
    create(svg)
    expect(frames.size).toBe(0)
    expect(svg.querySelector('[data-part="bodyFill"]')?.getAttribute('d')).toMatch(/^M/)
  })

  it('途中で設定が変わったら、止まる・また動き出す', () => {
    const svg = createSvg()
    create(svg)
    play(3)
    expect(frames.size).toBe(1)
    setReduced(true)
    expect(frames.size).toBe(0)
    const still = picture(svg)
    play(3)
    expect(picture(svg)).toBe(still)
    setReduced(false)
    expect(frames.size).toBe(1)
  })

  it('画面の外と、別のタブを見ている間は止まる', () => {
    create(createSvg())
    const [observer] = observers
    observer.show(false)
    expect(frames.size).toBe(0)
    observer.show(true)
    expect(frames.size).toBe(1)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(frames.size).toBe(0)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(frames.size).toBe(1)
  })

  it('片付けたら、時計・聞き耳・待ち時間・絵を残さない', () => {
    const targets = [window, document]
    const added = targets.map((target) => vi.spyOn(target, 'addEventListener'))
    const removed = targets.map((target) => vi.spyOn(target, 'removeEventListener'))
    const namesOf = (spies: typeof added | typeof removed) =>
      spies.flatMap((spy) => spy.mock.calls.map(([type]) => type)).sort()
    const svg = createSvg()
    const character = create(svg)
    if ('rise' in character) character.rise()
    expect(namesOf(added)).toEqual(['pointermove', 'visibilitychange'])
    play(0.2)
    character.destroy()
    expect(namesOf(removed)).toEqual(['pointermove', 'visibilitychange'])
    expect(motionListeners.size).toBe(0)
    expect(observers.size).toBe(0)
    expect(frames.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(svg.childElementCount).toBe(0)
  })
})

it('同じ画面に2体いても、切り抜きの id がぶつからない', () => {
  standOf(createSvg())
  cornerOf(createSvg())
  standOf(createSvg())
  const ids = [...document.querySelectorAll('[id]')].map((element) => element.id)
  expect(ids.length).toBeGreaterThan(0)
  expect(new Set(ids).size).toBe(ids.length)
})

it('動きを減らす設定でも、呼ばれた表情には描き替える', () => {
  reduced = true
  const svg = createSvg()
  const stand = standOf(svg)
  stand.play('trouble', 'trouble')
  expect(svg.querySelector('[data-part="sweat"]')?.getAttribute('display')).toBe('inline')
  stand.play('proud', 'proud')
  expect(svg.querySelector('[data-part="sweat"]')?.getAttribute('display')).toBe('none')
  expect(frames.size).toBe(0)
})
