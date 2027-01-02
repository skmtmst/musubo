// @vitest-environment happy-dom
/*
 * 監査 WEB318/319：イベントの公開の状態。
 * - 318：状態の取得に失敗したら「読み込んでいます」のまま残さず、読み直しを出す
 * - 319：状態を変えたら、上の「申込の状況」の札も読み直す
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ getEvent: vi.fn(), getBookingSummary: vi.fn(), listSlots: vi.fn(), setEventLifecycle: vi.fn() }))

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => ({ get: (key: string) => (key === 'id' ? 'ev-1' : null) }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }) }))
vi.mock('@/components/shell/page-chrome', async () => ({ ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock() }))
vi.mock('@/v8/events/edit-form', () => ({ default: () => <div>フォーム</div> }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    eventsApi: {
      ...actual.eventsApi,
      getEvent: (...args: unknown[]) => net.getEvent(...args),
      getBookingSummary: (...args: unknown[]) => net.getBookingSummary(...args),
      listSlots: (...args: unknown[]) => net.listSlots(...args),
      setEventLifecycle: (...args: unknown[]) => net.setEventLifecycle(...args),
    },
  }
})

const { default: EditEventPage } = await import('./page')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-18T00:00:00.000Z'))
  document.documentElement.dataset.theme = 'v8'
  net.getEvent.mockReset()
  net.listSlots.mockReset()
  net.listSlots.mockResolvedValue({ items: [{ is_active: 1, starts_at: '2099-12-01T00:00:00Z', ends_at: '2099-12-01T02:00:00Z' }] })
  net.getBookingSummary.mockReset()
  net.getBookingSummary.mockResolvedValue({ confirmed: 1, totalCapacity: 10, requested: 0, waitlist: 0, cancelled: 0 })
  net.setEventLifecycle.mockReset()
})
afterEach(() => { cleanup(); delete document.documentElement.dataset.theme; vi.useRealTimers() })

/** 見出しの「…」を開いて、中の操作の名前を返す。 */
function menuLabels() {
  fireEvent.click(screen.getByRole('button', { name: 'イベントのその他の操作' }))
  const labels = screen.getAllByRole('menuitem').map(item => item.textContent)
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  return labels
}

describe('公開の状態（WEB318/319）', () => {
  it('申込の一覧へ表示中のイベントIDを渡す', async () => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    render(<EditEventPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'イベントのその他の操作' }))
    expect((await screen.findByText('申込の一覧を見る')).closest('a')?.getAttribute('href')).toBe('/events/bookings?id=ev-1')
  })
  it('下書きの状態と公開する操作は見出しに並び、数の帯には重ねない', async () => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', name: '2026大忘年会', lifecycle_status: 'draft', is_published: 0 })
    render(<EditEventPage />)
    const publish = await screen.findByRole('button', { name: '公開する' })
    const heading = publish.closest('[data-template-region="heading"]')!
    expect(heading.textContent).toContain('2026大忘年会')
    expect(heading.textContent).toContain('下書き')
    expect(document.querySelector('[data-template-region="stats"]')?.textContent).not.toContain('下書き')
  })
  it('予約数が取得できない場合は未取得として示し、undefined を表示しない', async () => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'draft', is_published: 0 })
    net.getBookingSummary.mockResolvedValue({ totalCapacity: null, requested: 0, waitlist: 0, cancelled: 0 })
    render(<EditEventPage />)
    await waitFor(() => expect(document.querySelector('[data-template-region="stats"]')?.textContent).toContain('— / —'))
    expect(document.querySelector('[data-template-region="stats"]')?.textContent).not.toContain('undefined')
  })

  it.each([['ended', '終了'], ['cancelled', '中止']])('%s の札には公開状態を変える操作を出さない', async (lifecycle_status, label) => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status, is_published: 1 })
    render(<EditEventPage />)
    const heading = document.querySelector('[data-template-region="heading"]')!
    await waitFor(() => expect(heading.textContent).toContain(label))
    expect(screen.queryByRole('button', { name: '一時停止する' })).toBeNull()
    expect(menuLabels()).toEqual(['お客様表示を確認', '申込の一覧を見る'])
  })

  it('これからの枠があると公開中の札と一時停止の操作を表示する', async () => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    render(<EditEventPage />)
    const pause = await screen.findByRole('button', { name: '一時停止する' })
    const heading = pause.closest('[data-template-region="heading"]')!
    await waitFor(() => expect(heading.textContent).toContain('公開中'))
    /* 見出しの「…」は1つ。お客様の表示・申込の一覧・残りの公開状態の操作を全部持つ。 */
    expect(heading.querySelectorAll('button[aria-haspopup="menu"]')).toHaveLength(1)
    expect(within(heading as HTMLElement).getByRole('link', { name: '変更の影響を確認' }).getAttribute('href')).toBe('/events/change-review?id=ev-1')
    expect(menuLabels()).toEqual(['お客様表示を確認', '申込の一覧を見る', 'イベントを終了する', '中止する'])
  })

  it('すべての枠の終了日時が過ぎた公開中イベントは開催終了の札と一時停止する操作を残し、イベントを終了するの確かめの窓で非表示と元に戻せないことを示す', async () => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    net.listSlots.mockResolvedValue({ items: [{ is_active: 1, starts_at: '2026-01-01T00:00:00Z', ends_at: '2026-01-01T02:00:00Z' }] })
    net.setEventLifecycle.mockResolvedValue({ lifecycle_status: 'ended' })
    render(<EditEventPage />)
    const pause = await screen.findByRole('button', { name: '一時停止する' })
    expect(pause.closest('[data-template-region="heading"]')?.textContent).toContain('開催終了')
    expect(screen.queryByRole('button', { name: '受付を終了する' })).toBeNull()
    expect(screen.queryByRole('button', { name: '終了する' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'イベントのその他の操作' }))
    const finishItem = await screen.findByRole('menuitem', { name: 'イベントを終了する' })
    expect(await screen.findByRole('menuitem', { name: '中止する' })).toBeTruthy()
    fireEvent.click(finishItem)
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('このイベントを終了しますか？')).toBeTruthy()
    expect(dialog.textContent).toContain('お客さまの画面から消え')
    expect(dialog.textContent).toContain('元に戻すことはできません')
    const confirmButton = within(dialog).getByRole('button', { name: 'イベントを終了する' })
    expect(confirmButton.getAttribute('data-variant')).toBe('danger')
    expect(confirmButton.getAttribute('data-dialog-action')).toBe('danger')
    fireEvent.click(confirmButton)
    await waitFor(() => expect(net.setEventLifecycle).toHaveBeenCalledWith('acc-1', 'ev-1', expect.objectContaining({ to: 'ended' })))
    await waitFor(() => expect(screen.queryByRole('button', { name: '一時停止する' })).toBeNull())
    expect(menuLabels()).toEqual(['お客様表示を確認', '申込の一覧を見る'])
    expect(document.querySelector('[data-template-region="heading"]')?.textContent).toContain('終了')
  })

  it('開始していて終了していない枠がある公開中イベントは開催中と表示し、開催終了にしない', async () => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    net.listSlots.mockResolvedValue({
      items: [
        { is_active: 1, starts_at: '2026-01-01T00:00:00Z', ends_at: '2026-01-01T02:00:00Z' },
        { is_active: 1, starts_at: '2026-11-17T23:00:00Z', ends_at: '2026-11-18T01:00:00Z' },
      ],
    })
    render(<EditEventPage />)
    const pause = await screen.findByRole('button', { name: '一時停止する' })
    const heading = pause.closest('[data-template-region="heading"]')!
    expect(heading.textContent).toContain('開催中')
    expect(heading.textContent).not.toContain('開催終了')
    expect(heading.textContent).not.toContain('日時未登録')
  })

  it.each([
    ['枠が0件', [], false],
    ['無効な枠だけ', [{ is_active: 0, starts_at: '2026-01-01T00:00:00Z', ends_at: '2026-01-01T02:00:00Z' }], false],
    ['過去の開始日時で終了日時が無い枠だけ', [{ is_active: 1, starts_at: '2026-01-01T00:00:00Z' }], true],
  ])('有効な日時が無い公開中イベント（%s）は日時未登録と表示し、開催終了にしない', async (_caseName, items, expectsNotice) => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    net.listSlots.mockResolvedValue({ items })
    render(<EditEventPage />)
    const pause = await screen.findByRole('button', { name: '一時停止する' })
    const heading = pause.closest('[data-template-region="heading"]')!
    expect(heading.textContent).toContain('日時未登録')
    expect(heading.textContent).not.toContain('開催終了')
    if (expectsNotice) {
      expect(await screen.findByText(/日時を確かめてください/)).toBeTruthy()
    } else {
      expect(screen.queryByText(/日時を確かめてください/)).toBeNull()
    }
  })

  it.each([
    ['終了日時が無い未来の枠', [{ is_active: 1, starts_at: '2099-12-01T10:00:00Z' }]],
    ['終了日時が開始日時より前の未来の枠', [{ is_active: 1, starts_at: '2099-12-01T10:00:00Z', ends_at: '2099-12-01T09:00:00Z' }]],
  ])('終わりの日時がおかしい未来の有効枠（%s）は開催終了にせず公開中と注意を表示する', async (_caseName, items) => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    net.listSlots.mockResolvedValue({ items })
    render(<EditEventPage />)
    const pause = await screen.findByRole('button', { name: '一時停止する' })
    const heading = pause.closest('[data-template-region="heading"]')!
    expect(heading.textContent).toContain('公開中')
    expect(heading.textContent).not.toContain('開催終了')
    expect(await screen.findByText(/日時を確かめてください/)).toBeTruthy()
  })

  it('画面を開いたまま時間がたつと開催の状態が変わり、画面を閉じるとタイマーを止める', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date('2026-11-18T00:00:00.000Z'))
    const clearSpy = vi.spyOn(window, 'clearInterval')
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    net.listSlots.mockResolvedValue({
      items: [{ is_active: 1, starts_at: '2026-11-18T00:01:00.000Z', ends_at: '2026-11-18T00:02:00.000Z' }],
    })
    const view = render(<EditEventPage />)
    const pause = await screen.findByRole('button', { name: '一時停止する' })
    const heading = pause.closest('[data-template-region="heading"]')!
    expect(heading.textContent).toContain('公開中')

    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(heading.textContent).toContain('開催中')

    // タブ復帰（focus）でも現在時刻で再判定される
    vi.setSystemTime(new Date('2026-11-18T00:02:00.000Z'))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(heading.textContent).toContain('開催終了')

    clearSpy.mockClear()
    view.unmount()
    expect(clearSpy).toHaveBeenCalled()
    clearSpy.mockRestore()
  })

  it('状態が読めなかったら、読み直しを出す', async () => {
    net.getEvent.mockRejectedValue(new Error('down'))
    render(<EditEventPage />)
    await waitFor(() => expect(screen.getByText('公開の状態を読み込めませんでした。')).toBeTruthy())
    expect(screen.queryByText('状態を読み込んでいます…')).toBeNull()
  })

  it('一時停止したら、申込の状況の札も一時停止になる', async () => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    net.setEventLifecycle.mockResolvedValue({ lifecycle_status: 'paused' })
    render(<EditEventPage />)
    const pause = await screen.findByRole('button', { name: '一時停止する' })
    expect(pause.closest('[data-template-region="heading"]')).toBeTruthy()
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'paused', is_published: 1 })
    await act(async () => { pause.click() })
    const reason = document.body.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { fireEvent.change(reason, { target: { value: '台風' } }) })
    const confirm = screen.getAllByRole('button', { name: '一時停止する' }).at(-1)!
    await act(async () => { confirm.click() })
    await waitFor(() => expect(document.querySelector('[data-template-region="heading"]')?.textContent).toContain('停止中'))
    expect(net.setEventLifecycle).toHaveBeenCalledWith('acc-1', 'ev-1', expect.objectContaining({ to: 'paused', reason: '台風' }))
    expect(net.getEvent).toHaveBeenCalledTimes(2)
  })

  it('理由なしの中止を止め、二度押しと失敗後の再送でも同じ操作の鍵を使う', async () => {
    net.getEvent.mockResolvedValue({ id: 'ev-1', lifecycle_status: 'published', is_published: 1 })
    let fail!: (error: unknown) => void
    net.setEventLifecycle.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject })).mockResolvedValue({ lifecycle_status: 'cancelled' })
    render(<EditEventPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'イベントのその他の操作' }))
    const cancel = await screen.findByRole('menuitem', { name: '中止する' })
    await act(async () => { cancel.click() })
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('LINEアカウント')
    expect(dialog.textContent).toContain('環境')
    let confirm = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '中止する')!
    expect(confirm.disabled).toBe(true)
    expect(net.setEventLifecycle).not.toHaveBeenCalled()
    await act(async () => { fireEvent.change(dialog.querySelector('textarea')!, { target: { value: '荒天のため中止' } }) })
    confirm = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '中止する')!
    await act(async () => { confirm.click(); confirm.click() })
    expect(net.setEventLifecycle).toHaveBeenCalledTimes(1)
    const key = net.setEventLifecycle.mock.calls[0][2].idempotency_key
    await act(async () => { fail(new Error('offline')) })
    await waitFor(() => expect(dialog.textContent).toContain('変えられませんでした'))
    expect(dialog.querySelector('textarea')?.value).toBe('荒天のため中止')
    confirm = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '中止する')!
    await act(async () => { confirm.click() })
    expect(net.setEventLifecycle).toHaveBeenLastCalledWith('acc-1', 'ev-1', { to: 'cancelled', reason: '荒天のため中止', idempotency_key: key })
  })
})
