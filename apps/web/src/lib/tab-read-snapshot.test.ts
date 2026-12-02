// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { clearTabReadSnapshots, forgetTabSnapshot, readTabSnapshot, writeTabSnapshot } from './tab-read-snapshot'

afterEach(() => { window.sessionStorage.clear() })

it('決めた長さより新しい控えだけを返し、古い控えは捨てる', () => {
  writeTabSnapshot('a', { n: 1 }, 1_000)
  expect(readTabSnapshot('a', 500, 1_499)).toEqual({ n: 1 })
  expect(readTabSnapshot('a', 500, 1_500)).toBeNull()
  expect(readTabSnapshot('a', 500, 1_200)).toBeNull()
})

it('長さが0なら控えを使わない', () => {
  writeTabSnapshot('a', { n: 1 }, 1_000)
  expect(readTabSnapshot('a', 0, 1_000)).toBeNull()
})

it('壊れた控え・先の時刻の控えは読まずに捨てる', () => {
  window.sessionStorage.setItem('lh:snapshot:broken', '{')
  expect(readTabSnapshot('broken', 1_000, 0)).toBeNull()
  expect(window.sessionStorage.getItem('lh:snapshot:broken')).toBeNull()
  writeTabSnapshot('future', { n: 1 }, 5_000)
  expect(readTabSnapshot('future', 1_000, 4_000)).toBeNull()
})

it('1件だけ捨てる・このタブの控えをまとめて捨てる（ほかの保存は残す）', () => {
  writeTabSnapshot('a', 1, 0)
  writeTabSnapshot('b', 2, 0)
  window.sessionStorage.setItem('other', 'keep')
  forgetTabSnapshot('a')
  expect(readTabSnapshot('a', 10, 1)).toBeNull()
  expect(readTabSnapshot('b', 10, 1)).toBe(2)
  clearTabReadSnapshots()
  expect(readTabSnapshot('b', 10, 1)).toBeNull()
  expect(window.sessionStorage.getItem('other')).toBe('keep')
})
