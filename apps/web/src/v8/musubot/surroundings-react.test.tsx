// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Box } from './placement'
import { useSurroundings } from './surroundings'

const noop = () => {}

function Probe() {
  const host = useRef<HTMLDivElement>(null)
  const { lift, tucked, hidden } = useSurroundings({ active: true, shape: 'home', phone: false, floor: 0, host, onChange: noop })
  return <div ref={host} data-musubot data-testid="probe" data-place={hidden ? '隠れる' : tucked ? '右はし' : `上へ${lift}`} />
}

const place = () => document.querySelector<HTMLElement>('[data-musubot]')?.dataset.place
const isMoving = () => document.querySelector('[data-musubot]')?.hasAttribute('data-moving')

/** 画面の幅と高さを決めて、押すボタンを1つ置く。`stacked` は、縦に並ぶ横長の操作のボタン。 */
function putButton(box: Box, stacked = false) {
  const parent = document.createElement('div')
  if (stacked) {
    parent.setAttribute('data-detail-actions', '')
    parent.setAttribute('data-action-layout', 'stacked')
  }
  const button = document.createElement('button')
  button.getBoundingClientRect = () => ({ ...box, x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top, toJSON: noop })
  parent.append(button)
  document.body.append(parent)
  return button
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('innerWidth', 1152)
  vi.stubGlobal('innerHeight', 1100)
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1152)
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('むすぼんの居場所', () => {
  it('下に押す物が無ければ、いつもの右下にいる', () => {
    render(<Probe />)
    expect(place()).toBe('上へ0')
  })

  it('普通のボタンが下にあれば、上へよける', () => {
    putButton({ left: 280, top: 995, right: 1100, bottom: 1031 })
    render(<Probe />)
    expect(place()).toMatch(/^上へ[1-9]/)
  })

  it('縦に並ぶ横長のボタンは、まだ画面の外にあっても、初めから右はしでよける', () => {
    putButton({ left: 280, top: 1498, right: 1100, bottom: 1534 }, true)
    render(<Probe />)
    expect(place()).toBe('右はし')
  })

  it('右はしにも場所が無ければ隠れる', () => {
    putButton({ left: 0, top: 0, right: 1152, bottom: 1100 })
    render(<Probe />)
    expect(place()).toBe('隠れる')
  })

  it('電話の下の安全域の分も足して測る', () => {
    const style = document.createElement('style')
    style.textContent = '[data-musubot] { padding-bottom: 34px }'
    document.head.append(style)
    // 安全域が無ければ丸窓の上に収まり、34 上がると重なる高さ。
    putButton({ left: 1000, top: 940, right: 1100, bottom: 980 })
    render(<Probe />)
    expect(place()).toMatch(/^上へ[1-9]/)
    style.remove()
  })

  it('むすぼんを押している間に画面が変わっても、押したことを無くさない', () => {
    render(<Probe />)
    act(() => {
      document.querySelector('[data-musubot]')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      window.dispatchEvent(new Event('scroll'))
    })
    expect(isMoving()).toBe(false)
    act(() => {
      window.dispatchEvent(new Event('pointerup'))
      vi.advanceTimersByTime(1)
      window.dispatchEvent(new Event('scroll'))
    })
    expect(isMoving()).toBe(true)
  })

  it('中身が変わっても、よけなくてよい時は、むすぼんをそのまま押せる', async () => {
    render(<Probe />)
    await act(async () => { putButton({ left: 10, top: 10, right: 60, bottom: 40 }) })
    act(() => { vi.advanceTimersByTime(100) })
    expect(isMoving()).toBe(false)
    await act(async () => { putButton({ left: 280, top: 995, right: 1100, bottom: 1031 }) })
    act(() => { vi.advanceTimersByTime(170) })
    expect(place()).toMatch(/^上へ[1-9]/)
    expect(isMoving()).toBe(true)
  })

  it('画面を送ると、よけ終わるまで下の物を押せる印を付け、終わったら外す', () => {
    render(<Probe />)
    putButton({ left: 280, top: 995, right: 1100, bottom: 1031 })
    act(() => { window.dispatchEvent(new Event('scroll')) })
    expect(isMoving()).toBe(true)
    act(() => { vi.advanceTimersByTime(100) })
    expect(place()).toMatch(/^上へ[1-9]/)
    act(() => { vi.advanceTimersByTime(500) })
    expect(isMoving()).toBe(false)
  })
})
