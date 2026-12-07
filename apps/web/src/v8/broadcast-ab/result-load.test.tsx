// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import BroadcastAbResult, { useAbResult } from './result'

function Page({ id = 'broadcast-1' }: { id?: string }) {
  const ab = useAbResult(id)
  return (
    <>
      <p>配信の概要</p>
      <button type="button" onClick={() => void ab.reload()}>手動再読込</button>
      <BroadcastAbResult broadcastId={id} ab={ab} canSend={false} accounts={[]} />
    </>
  )
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('HTTP 200 の失敗を知らせ、再試行で結果を読み直す', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(json({ success: false, error: 'unavailable' }))
    .mockResolvedValueOnce(json({ success: true, data: { status: 'testing', variants: [], remainder: { count: 0 } } }))
  vi.stubGlobal('fetch', fetchMock)
  render(<Page />)
  expect(await screen.findByText('結果を読めませんでした。')).toBeTruthy()
  expect(screen.getByText('配信の概要')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'もう一度試す' }))
  await waitFor(() => expect(screen.queryByText('結果を読めませんでした。')).toBeNull())
  expect(screen.getByText('A/B の結果')).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('404 だけを未設定として区画を隠す', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'not_found' }, 404)))
  render(<Page />)
  await waitFor(() => expect(screen.queryByText('読み込んでいます…')).toBeNull())
  expect(screen.queryByText('A/B の結果')).toBeNull()
  expect(screen.getByText('配信の概要')).toBeTruthy()
})

it('成功でも結果が空なら未設定と扱わず失敗を知らせる', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ success: true, data: null })))
  render(<Page />)
  expect(await screen.findByText('結果を読めませんでした。')).toBeTruthy()
})

it('サーバー失敗も区画だけに知らせる', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'unavailable' }, 503)))
  render(<Page />)
  expect(await screen.findByText('結果を読めませんでした。')).toBeTruthy()
  expect(screen.getByText('配信の概要')).toBeTruthy()
})

it('権限不足を未設定と偽らず、失敗として示す', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'forbidden' }, 403)))
  render(<Page />)
  expect(await screen.findByText('結果を読めませんでした。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'A を送る' })).toBeNull()
})

it('読み込み中は共通の読み込み状態を出し、再試行を連続で押しても1回しか要求しない', async () => {
  let resolveRetry!: (res: Response) => void
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(json({ success: false, error: 'unavailable' }))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRetry = resolve }))
  vi.stubGlobal('fetch', fetchMock)
  const view = render(<Page />)
  const retry = await screen.findByRole('button', { name: 'もう一度試す' })
  const beforeRetry = fetchMock.mock.calls.length
  fireEvent.click(retry)
  fireEvent.click(retry)
  expect(fetchMock).toHaveBeenCalledTimes(beforeRetry + 1)
  expect(view.container.querySelector('[data-list-state="loading"]')).not.toBeNull()
  resolveRetry(json({ success: true, data: { status: 'testing', variants: [], remainder: { count: 0 } } }))
  await waitFor(() => expect(view.container.querySelector('[data-list-state="loading"]')).toBeNull())
})

it('配信 A の読込中に配信 B へ切り替えたとき、遅れて返った A が B の表示や処理中ロックを壊さない', async () => {
  let resolveA!: (res: Response) => void
  let resolveB!: (res: Response) => void
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('broadcast-a')) {
      return new Promise<Response>((resolve) => { resolveA = resolve })
    }
    if (url.includes('broadcast-b')) {
      return new Promise<Response>((resolve) => { resolveB = resolve })
    }
    throw new Error(`unexpected url: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  const view = render(<Page id="broadcast-a" />)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(view.container.querySelector('[data-list-state="loading"]')).not.toBeNull()

  view.rerender(<Page id="broadcast-b" />)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(view.container.querySelector('[data-list-state="loading"]')).not.toBeNull()

  // B がまだ読込中の間に A が完了しても、A の結果で B の画面を上書きせず、B のロックも解除しない
  resolveA(json({
    success: true,
    data: {
      status: 'decided',
      metric: 'click',
      decideAfterMinutes: 120,
      winner: 'A',
      fallback: false,
      variants: [{ key: 'A', label: 'A専用文言', sent: 50, clickRate: 0.2, purchases: null, bookings: null }],
      remainder: { count: 100, sentAt: '2026-12-02T10:00:00Z', scheduledAt: null },
    },
  }))
  await new Promise((r) => setTimeout(r, 20))

  expect(screen.queryByText(/A専用文言/)).toBeNull()
  expect(view.container.querySelector('[data-list-state="loading"]')).not.toBeNull()

  // B がまだ処理中なので、手動再読込を押しても重複リクエストは飛ばない
  fireEvent.click(screen.getByRole('button', { name: '手動再読込' }))
  expect(fetchMock).toHaveBeenCalledTimes(2)

  // B が完了したら B の結果が表示され、ロックも解除されて再読込できるようになる
  resolveB(json({
    success: true,
    data: {
      status: 'decided',
      metric: 'click',
      decideAfterMinutes: 120,
      winner: 'B',
      fallback: false,
      variants: [{ key: 'B', label: 'B専用文言', sent: 60, clickRate: 0.35, purchases: null, bookings: null }],
      remainder: { count: 80, sentAt: '2026-12-02T11:00:00Z', scheduledAt: null },
    },
  }))
  expect(await screen.findByText(/B専用文言/)).toBeTruthy()
  expect(view.container.querySelector('[data-list-state="loading"]')).toBeNull()

  // B の完了後はロックが解除され、手動再読込で再取得できる
  fireEvent.click(screen.getByRole('button', { name: '手動再読込' }))
  expect(fetchMock).toHaveBeenCalledTimes(3)
})
