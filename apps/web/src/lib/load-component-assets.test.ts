// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadComponentAssets } from './load-component-assets'

type Runtime = typeof globalThis & { _N_E_STYLE_LOAD?: (href: string) => Promise<void> }
const runtime = globalThis as Runtime
const happy = (window as Window & { happyDOM?: { settings: { disableCSSFileLoading: boolean; handleDisabledFileLoadingAsSuccess: boolean } } }).happyDOM
let previousLoading: boolean | undefined
let previousSuccess: boolean | undefined
beforeEach(() => {
  previousLoading = happy?.settings.disableCSSFileLoading
  previousSuccess = happy?.settings.handleDisabledFileLoadingAsSuccess
  if (happy) { happy.settings.disableCSSFileLoading = true; happy.settings.handleDisabledFileLoadingAsSuccess = true }
})
afterEach(() => {
  document.head.querySelectorAll('link[data-asset-test]').forEach(link => link.remove())
  if (happy && previousLoading !== undefined) happy.settings.disableCSSFileLoading = previousLoading
  if (happy && previousSuccess !== undefined) happy.settings.handleDisabledFileLoadingAsSuccess = previousSuccess
  vi.unstubAllGlobals()
})
function nextStyle(href: string) { return runtime._N_E_STYLE_LOAD!(href) }
function markLink(href: string) { const link = document.head.querySelector<HTMLLinkElement>(`link[href$="${href}"]`)!; link.dataset.assetTest = ''; return link }

it('CSSが読めるまでNextへ登録せず、呼び出し直後には元の受け口を戻す', async () => {
  const register = vi.fn(() => Promise.resolve())
  vi.stubGlobal('_N_E_STYLE_LOAD', register)
  const result = loadComponentAssets(() => nextStyle('/asset-ready.css').then(() => '部品'))
  expect(runtime._N_E_STYLE_LOAD).toBe(register)
  expect(register).not.toHaveBeenCalled()
  const link = markLink('/asset-ready.css')
  expect(link.getAttribute('href')).toBe('/asset-ready.css')
  link.dispatchEvent(new Event('load'))
  expect(register).not.toHaveBeenCalled()
  link.dispatchEvent(new Event('load'))
  await expect(result).resolves.toBe('部品')
  expect(register).toHaveBeenCalledWith('/asset-ready.css')
})

it('CSS失敗を描画へ登録せずに返し、再試行では取得し直す', async () => {
  const register = vi.fn(() => Promise.resolve())
  vi.stubGlobal('_N_E_STYLE_LOAD', register)
  const first = loadComponentAssets(() => nextStyle('/asset-retry.css'), { cssFailure: 'reject' })
  const rejected = expect(first).rejects.toThrow('stylesheet')
  markLink('/asset-retry.css').dispatchEvent(new Event('error'))
  await rejected
  expect(register).not.toHaveBeenCalled()
  const retry = loadComponentAssets(() => nextStyle('/asset-retry.css'), { cssFailure: 'reject' })
  const link = markLink('/asset-retry.css')
  link.dispatchEvent(new Event('load'))
  link.dispatchEvent(new Event('load'))
  await retry
  expect(register).toHaveBeenCalledTimes(1)
})

it('同時読込をそれぞれ完了し、同期例外でも受け口を戻す', async () => {
  const register = vi.fn(() => Promise.resolve())
  vi.stubGlobal('_N_E_STYLE_LOAD', register)
  const one = loadComponentAssets(() => nextStyle('/asset-shared.css'))
  const two = loadComponentAssets(() => nextStyle('/asset-shared.css'))
  expect(document.head.querySelectorAll('link[href$="/asset-shared.css"]')).toHaveLength(2)
  for (const link of document.head.querySelectorAll<HTMLLinkElement>('link[href$="/asset-shared.css"]')) { link.dataset.assetTest = ''; link.dispatchEvent(new Event('load')); link.dispatchEvent(new Event('load')) }
  await Promise.all([one, two])
  await expect(loadComponentAssets(() => { throw new Error('同期失敗') })).rejects.toThrow('同期失敗')
  expect(runtime._N_E_STYLE_LOAD).toBe(register)
})

it('Webpackのlinkの失敗処理を一度だけ完了し、再試行できる', async () => {
  const register = vi.fn(() => Promise.resolve())
  vi.stubGlobal('_N_E_STYLE_LOAD', register)
  const create = document.createElement
  const descriptor = Object.getOwnPropertyDescriptor(document, 'createElement')
  const webpack = () => new Promise<void>((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'; link.href = '/asset-webpack.css'
    const loaded = () => resolve()
    const failed = () => { link.parentNode!.removeChild(link); reject(new Error('chunk failed')) }
    link.onload = loaded; link.onerror = failed
    void nextStyle('/asset-webpack.css').then(loaded, failed)
  })
  const first = loadComponentAssets(webpack, { cssFailure: 'reject' })
  expect(document.createElement).toBe(create)
  expect(Object.getOwnPropertyDescriptor(document, 'createElement')).toEqual(descriptor)
  const rejected = expect(first).rejects.toThrow('chunk failed')
  markLink('/asset-webpack.css').dispatchEvent(new Event('error'))
  await rejected
  expect(register).not.toHaveBeenCalled()
  const retry = loadComponentAssets(webpack, { cssFailure: 'reject' })
  const link = markLink('/asset-webpack.css')
  link.dispatchEvent(new Event('load')); link.dispatchEvent(new Event('load'))
  await retry
  expect(register).toHaveBeenCalledTimes(1)
})

it('CSSだけが失敗してもNextへ渡し、部品の読み込みは完了する', async () => {
  const register = vi.fn(() => Promise.resolve())
  vi.stubGlobal('_N_E_STYLE_LOAD', register)
  const result = loadComponentAssets(() => nextStyle('/asset-fallback.css').then(() => '表示'))
  const settled = expect(result).resolves.toBe('表示')
  markLink('/asset-fallback.css').dispatchEvent(new Event('error'))
  await settled
  expect(register).toHaveBeenCalledWith('/asset-fallback.css')
})

it('CSSの通知がなくても12秒でNextへ渡す', async () => {
  vi.useFakeTimers()
  try {
    const register = vi.fn(() => Promise.resolve())
    vi.stubGlobal('_N_E_STYLE_LOAD', register)
    const result = loadComponentAssets(() => nextStyle('/asset-timeout.css').then(() => '表示'))
    markLink('/asset-timeout.css')
    await vi.advanceTimersByTimeAsync(11999)
    expect(register).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(register).toHaveBeenCalledWith('/asset-timeout.css')
    await expect(result).resolves.toBe('表示')
  } finally { vi.useRealTimers() }
})

it('Nextの保留中のstylesheetにも失敗を通知し、後から取得できるlinkは残す', async () => {
  const failed = vi.fn()
  const register = vi.fn(() => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'; link.href = '/asset-notify.css'; link.dataset.assetTest = ''
    Object.defineProperty(link, 'sheet', { get: () => null })
    link.addEventListener('error', failed)
    document.head.append(link)
    return Promise.resolve()
  })
  vi.stubGlobal('_N_E_STYLE_LOAD', register)
  const result = loadComponentAssets(() => nextStyle('/asset-notify.css'))
  markLink('/asset-notify.css').dispatchEvent(new Event('error'))
  await result
  expect(failed).toHaveBeenCalledTimes(1)
  expect(document.head.querySelector('link[rel="stylesheet"][href="/asset-notify.css"]')).not.toBeNull()
})
