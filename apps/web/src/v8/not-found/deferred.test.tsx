// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const assets = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('@/lib/load-component-assets', () => ({ loadComponentAssets: assets.load }))

import DeferredNotFound from './deferred'

const loaded = { default: () => <h2>本体の案内</h2> }

beforeEach(() => { assets.load.mockReset() })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('本体を読み終えるまで読み込み中を出し、読めたら本体に替える', async () => {
  let finish!: (value: typeof loaded) => void
  assets.load.mockReturnValue(new Promise((resolve) => { finish = resolve }))
  render(<DeferredNotFound />)
  expect(screen.queryByText('本体の案内')).toBeNull()
  expect(document.querySelector('[aria-busy="true"], [role="status"]')).not.toBeNull()
  finish(loaded)
  expect(await screen.findByText('本体の案内')).toBeTruthy()
  expect(assets.load).toHaveBeenCalledTimes(1)
})

it('読めなければ見つからないことと次の操作を出し、やり直すとその場で取り直す', async () => {
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
  assets.load.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(loaded)
  render(<DeferredNotFound />)
  expect(await screen.findByText('ページが見つかりません')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  expect(await screen.findByText('本体の案内')).toBeTruthy()
  expect(screen.queryByText('ページが見つかりません')).toBeNull()
  expect(reload).not.toHaveBeenCalled()
})

it('配備で部品が入れ替わった失敗は、画面ごと開き直す', async () => {
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
  assets.load.mockRejectedValue(Object.assign(new Error('missing'), { name: 'ChunkLoadError' }))
  render(<DeferredNotFound />)
  fireEvent.click(await screen.findByRole('button', { name: 'もう一度読み込む' }))
  expect(reload).toHaveBeenCalledTimes(1)
  expect(assets.load).toHaveBeenCalledTimes(1)
})
