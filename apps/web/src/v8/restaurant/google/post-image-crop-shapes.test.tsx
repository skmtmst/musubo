// @vitest-environment happy-dom
/*
 * 切り取りの窓：画像の全体を見せ、切り取る形を選べる。
 * 最初は「元のまま」（画像いっぱい）。形を選ぶと、その形でいちばん大きい枠になる。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PostImageCrop } from './post-image-crop'

const resizeCallbacks: Array<() => void> = []
let drawImage: ReturnType<typeof vi.fn>
let canvasSizes: Array<{ width: number; height: number }>

beforeEach(() => {
  resizeCallbacks.length = 0
  canvasSizes = []
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resizeCallbacks.push(cb) } observe() {} disconnect() {} })
  drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb) {
    canvasSizes.push({ width: this.width, height: this.height })
    cb(new Blob(['x'], { type: 'image/jpeg' }))
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function open(target: 'google' | 'instagram' | 'square', natural: { width: number; height: number }) {
  const onConfirm = vi.fn(async () => {})
  const view = render(<PostImageCrop target={target} source={{ url: 'https://example.test/a.jpg', name: 'a.jpg' }} onClose={vi.fn()} onConfirm={onConfirm} />)
  const img = view.container.querySelector('img') as HTMLImageElement
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: natural.width })
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: natural.height })
  for (const el of view.container.querySelectorAll('div')) {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ width: 526, height: 366, top: 0, left: 0, right: 526, bottom: 366, x: 0, y: 0, toJSON: () => ({}) })
  }
  act(() => { for (const cb of resizeCallbacks) cb() })
  fireEvent.load(img)
  return { ...view, onConfirm }
}
const chip = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const confirm = () => fireEvent.click(screen.getByRole('button', { name: 'この位置で確定' }))

it('正方形の画像でも全体が見える状態で開き、「元のまま」で確定すると画像の全体を書き出す', async () => {
  const view = open('google', { width: 1000, height: 1000 })
  const canvas = view.container.querySelector('[data-crop-canvas]') as HTMLElement
  expect(canvas.style.width).toBe('366px')
  expect(canvas.style.height).toBe('366px')
  expect(chip('元のまま').getAttribute('aria-pressed')).toBe('true')
  const frame = view.container.querySelector('[data-crop-frame]') as HTMLElement
  expect([frame.style.left, frame.style.top, frame.style.width, frame.style.height]).toEqual(['0%', '0%', '100%', '100%'])
  confirm()
  await waitFor(() => expect(view.onConfirm).toHaveBeenCalledTimes(1))
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1000, 1000, 0, 0, 1200, 1200)
  expect(canvasSizes).toEqual([{ width: 1200, height: 1200 }])
})

it('形を選ぶと、その形でいちばん大きい枠を切り取る', async () => {
  const view = open('google', { width: 1000, height: 1000 })
  fireEvent.click(chip('横長 4:3'))
  expect(chip('横長 4:3').getAttribute('aria-pressed')).toBe('true')
  const frame = view.container.querySelector('[data-crop-frame]') as HTMLElement
  expect([frame.style.left, frame.style.top, frame.style.width, frame.style.height]).toEqual(['0%', '12.5%', '100%', '75%'])
  confirm()
  await waitFor(() => expect(view.onConfirm).toHaveBeenCalledTimes(1))
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 125, 1000, 750, 0, 0, 1200, 900)
})

it('枠の大きさを小さくして矢印キーで動かすと、切り取る範囲も動く', async () => {
  const view = open('google', { width: 1000, height: 1000 })
  fireEvent.click(chip('正方形'))
  fireEvent.change(screen.getByLabelText('枠の大きさ'), { target: { value: '0.5' } })
  const frame = view.container.querySelector('[data-crop-frame]') as HTMLElement
  expect([frame.style.left, frame.style.width]).toEqual(['25%', '50%'])
  fireEvent.keyDown(frame, { key: 'ArrowRight', shiftKey: true })
  expect(frame.style.left).toBe('35%')
  for (let i = 0; i < 5; i++) fireEvent.keyDown(frame, { key: 'ArrowRight', shiftKey: true })
  expect(frame.style.left).toBe('50%')
  confirm()
  await waitFor(() => expect(view.onConfirm).toHaveBeenCalledTimes(1))
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 500, 250, 500, 500, 0, 0, 1200, 1200)
})

it('Instagram に出せない細長い画像は「元のまま」を選べず、近い形から始まる', () => {
  open('instagram', { width: 500, height: 1500 })
  expect(chip('元のまま').disabled).toBe(true)
  expect(chip('縦長 4:5').getAttribute('aria-pressed')).toBe('true')
})

it('クーポンの画像は正方形だけ。形の選択は出さない', async () => {
  const view = open('square', { width: 1600, height: 1200 })
  expect(screen.queryByRole('button', { name: '元のまま' })).toBeNull()
  confirm()
  await waitFor(() => expect(view.onConfirm).toHaveBeenCalledTimes(1))
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 200, 0, 1200, 1200, 0, 0, 1080, 1080)
})
