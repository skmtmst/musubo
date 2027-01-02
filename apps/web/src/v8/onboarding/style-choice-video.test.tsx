// @vitest-environment happy-dom
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { setTestReducedMotion } from '@/test-utils/reduced-motion'
import StyleChoiceVideo from './style-choice-video'

afterEach(cleanup)
it('動きを減らすときは操作まで再生せず、失敗時は静止画と再試行表示に切り替わる', () => {
  setTestReducedMotion(true)
  const { container } = render(<StyleChoiceVideo style="consult" />)
  const video = container.querySelector('video')!
  expect(video.getAttribute('aria-label')).toBe('面談・相談のデモ動画')
  expect(video.autoplay).toBe(false)
  expect(video.getAttribute('src')).toContain('consultation.mp4')
  expect(video.getAttribute('poster')).toContain('consultation.jpg')
  fireEvent.click(screen.getByRole('button', { name: '動画を再生' }))
  expect(video.autoplay).toBe(true)
  fireEvent.play(video)
  expect(screen.queryByRole('button', { name: '動画を再生' })).toBeNull()
  fireEvent.error(video)
  expect(screen.getByText('動画を読み込めませんでした')).toBeTruthy()
  expect(container.querySelector('img')?.getAttribute('src')).toContain('consultation.jpg')
  expect(screen.getByRole('button', { name: 'もう一度' })).toBeTruthy()
})
it('ホテルの見本動画は3.5MB以下の実ファイルとポスターを参照し、動きを減らす設定と読込失敗に対応する', () => {
  const publicDir = resolve(process.cwd(), 'public/onboarding/style-demos')
  const mp4Path = resolve(publicDir, 'hotel.mp4')
  const jpgPath = resolve(publicDir, 'hotel.jpg')
  expect(existsSync(mp4Path)).toBe(true)
  expect(existsSync(jpgPath)).toBe(true)
  const mp4Bytes = statSync(mp4Path).size
  expect(mp4Bytes).toBeGreaterThan(10 * 1024)
  expect(mp4Bytes).toBeLessThanOrEqual(3.5 * 1024 * 1024)
  expect(statSync(jpgPath).size).toBeGreaterThan(1024)

  setTestReducedMotion(true)
  const { container } = render(<StyleChoiceVideo style="hotel" accountName="見本 ホテル" />)
  const video = container.querySelector('video')!
  expect(video.getAttribute('aria-label')).toBe('ホテルのデモ動画')
  expect(video.autoplay).toBe(false)
  expect(video.getAttribute('src')).toBe('/onboarding/style-demos/hotel.mp4')
  expect(video.getAttribute('poster')).toBe('/onboarding/style-demos/hotel.jpg')
  expect(screen.getByRole('button', { name: '動画を再生' })).toBeTruthy()

  fireEvent.error(video)
  expect(screen.getByText('動画を読み込めませんでした')).toBeTruthy()
  const fallbackImg = screen.getByRole('img', { name: 'ホテルの見本画像' })
  expect(fallbackImg.getAttribute('src')).toBe('/onboarding/style-demos/hotel.jpg')
  expect(screen.getByRole('button', { name: 'もう一度' })).toBeTruthy()
})
it('通常は無音で繰り返す', () => {
  setTestReducedMotion(false)
  const { container } = render(<StyleChoiceVideo style="salon" />)
  const video = container.querySelector('video')!
  expect(video.autoplay).toBe(true)
  expect(video.muted).toBe(true)
  expect(video.loop).toBe(true)
})
