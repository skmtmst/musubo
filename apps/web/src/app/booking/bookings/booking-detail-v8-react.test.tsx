// @vitest-environment happy-dom
/*
 * ★V8-B 予約の詳細（`AjZhH`）の小窓。
 * 差し替えるのは見た目だけ。来店回数・閉じる・取り消す・変えるが実在する。
 * 卓・人数・アレルギーは予約のデータに無いので出さない。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  getBooking: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    bookingApi: {
      ...actual.bookingApi,
      getBooking: apiMocks.getBooking,
    },
  }
})

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/booking/bookings',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import BookingDetailV8 from './booking-detail'

const BOOKING = {
  id: 'booking-1',
  friend_id: null,
  booking_customer_id: 'customer-1',
  starts_at: '2026-10-02T19:00:00+09:00',
  ends_at: '2026-10-02T21:00:00+09:00',
  status: 'confirmed',
  customer_note: null,
  internal_note: null,
  price_at_booking: 8800,
  menu_name: '秋の鹿肉コース',
  staff_name: '佐藤',
  friend_name: '見本 182',
  requested_at: '2026-10-01T10:00:00+09:00',
  decided_at: null,
  external_event_id: null,
  staff_id: 'staff-1',
  source: 'phone',
} as unknown as import('@/lib/api').BookingRequest

const mounted: Array<{ root: Root; host: HTMLElement }> = []

function render(onCancel = vi.fn(), booking = BOOKING, accountId: string | null = 'account-1'): { host: HTMLElement; onCancel: ReturnType<typeof vi.fn> } {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  mounted.push({ root, host })
  act(() => {
    root.render(
      <BookingDetailV8
        booking={booking}
        accountId={accountId}
        canOperate
        onClose={() => undefined}
        onCancel={onCancel}
        detailHref="/booking/bookings/detail?id=booking-1"
      />,
    )
  })
  return { host, onCancel }
}

describe('予約の詳細のV8（AjZhH）', () => {
  beforeEach(() => {
    apiMocks.getBooking.mockResolvedValue({ booking: { historyTotal: 3 } })
  })

  afterEach(async () => {
    await act(async () => {
      for (const { root } of mounted) root.unmount()
    })
    for (const { host } of mounted) host.remove()
    mounted.length = 0
    vi.clearAllMocks()
  })

  it('店舗が未選択なら来店回数は読み込み中にせず「—」を表示し、取得しない', async () => {
    render(vi.fn(), BOOKING, null)
    await act(async () => undefined)
    const history = [...document.querySelectorAll('dt')].find((el) => el.textContent === 'これまでの来店')!.nextElementSibling!
    expect(history.getAttribute('aria-busy')).toBe('false')
    expect(history.textContent).toBe('—')
    expect(apiMocks.getBooking).not.toHaveBeenCalled()
  })

  it('小窓のまま店舗の選択が外れても、前の来店回数や読み込み中を残さない', async () => {
    render()
    await act(async () => undefined)
    expect(document.body.textContent).toContain('3回')
    act(() => mounted.at(-1)!.root.render(<BookingDetailV8 booking={BOOKING} accountId={null} canOperate onClose={() => undefined} onCancel={() => undefined} detailHref="/booking/bookings/detail?id=booking-1" />))
    const history = [...document.querySelectorAll('dt')].find((el) => el.textContent === 'これまでの来店')!.nextElementSibling!
    expect(history.getAttribute('aria-busy')).toBe('false')
    expect(history.textContent).toBe('—')
    expect(apiMocks.getBooking).toHaveBeenCalledTimes(1)
  })

  it('未知の予約元でも詳細を表示する', async () => {
    render(vi.fn(), { ...BOOKING, source: '__proto__' } as typeof BOOKING)
    await act(async () => undefined)
    expect(document.body.textContent).toContain('__proto__から')
    expect(document.body.textContent).not.toContain('[object Object]')
  })

  it('板IDと中身・3つのボタンを出す', async () => {
    render()
    await act(async () => undefined)
    await act(async () => undefined)
    // 小窓は portal で body 直下へ移る。
    expect(document.querySelector('[data-design-node="AjZhH"]')).not.toBeNull()
    expect(document.body.textContent).toContain('見本 182さん')
    expect(document.body.textContent).toContain('秋の鹿肉コース')
    expect(document.body.textContent).toContain('3回')
    expect(document.querySelector('[role="dialog"] button[aria-label="閉じる"]')).not.toBeNull()
    for (const label of ['取り消す', '変更する']) {
      expect(document.body.textContent).toContain(label)
    }
  })

  it('来店回数の読み込み中は文字を出さず骨組みにする', async () => {
    let resolveLoad!: (value: { booking: { historyTotal: number } }) => void
    apiMocks.getBooking.mockReturnValueOnce(new Promise((resolve) => { resolveLoad = resolve }))
    render()
    await act(async () => undefined)
    // 「読み込んでいます」の文字は置かず、入れ物が読み込み中と伝える。
    expect(document.body.textContent).not.toContain('読み込んでいます')
    const dd = [...document.querySelectorAll('dd')].find((el) => el.textContent?.includes('回') || el.getAttribute('aria-busy') === 'true')
    expect(dd?.getAttribute('aria-busy')).toBe('true')
    await act(async () => { resolveLoad({ booking: { historyTotal: 5 } }) })
    await act(async () => undefined)
    expect(document.body.textContent).toContain('5回')
  })

  describe('料金の表示', () => {
    const inquirySnapshot = { version: 1, name: '見本 相談メニュー', durationMinutes: 60, bufferAfterMinutes: 0, basePrice: 0, priceMode: 'inquiry' }
    const zeroBooking = { ...BOOKING, price_at_booking: 0, menu_name: '見本 相談メニュー' } as typeof BOOKING
    const menuLine = (name: string) => [...document.querySelectorAll('dd')].find((el) => el.textContent?.includes(name))

    it('料金が「お問い合わせ」のメニューの予約は ¥0 と出さず「お問い合わせ」と出す', async () => {
      apiMocks.getBooking.mockResolvedValue({ booking: { historyTotal: 1, menuSnapshot: inquirySnapshot } })
      render(vi.fn(), zeroBooking)
      await act(async () => undefined)
      await act(async () => undefined)
      expect(menuLine('見本 相談メニュー')?.textContent).toContain('お問い合わせ')
      expect(menuLine('見本 相談メニュー')?.textContent).not.toContain('¥0')
    })

    it('料金が「無料」のメニューの予約は ¥0 ではなく「無料」と出す', async () => {
      apiMocks.getBooking.mockResolvedValue({ booking: { historyTotal: 1, menuSnapshot: { ...inquirySnapshot, priceMode: 'free' } } })
      render(vi.fn(), zeroBooking)
      await act(async () => undefined)
      await act(async () => undefined)
      expect(menuLine('見本 相談メニュー')?.textContent).toContain('無料')
      expect(menuLine('見本 相談メニュー')?.textContent).not.toContain('¥0')
    })

    it('0円の予約は料金の形を読み終わるまで ¥0 と出さない', async () => {
      let resolveLoad!: (value: unknown) => void
      apiMocks.getBooking.mockReturnValueOnce(new Promise((resolve) => { resolveLoad = resolve }))
      render(vi.fn(), zeroBooking)
      await act(async () => undefined)
      expect(menuLine('見本 相談メニュー')?.textContent).not.toContain('¥0')
      await act(async () => { resolveLoad({ booking: { historyTotal: 1, menuSnapshot: inquirySnapshot } }) })
      await act(async () => undefined)
      expect(menuLine('見本 相談メニュー')?.textContent).toContain('お問い合わせ')
    })

    it('料金の形を読めなかった0円の予約は ¥0 と言い切らず「—」にする', async () => {
      apiMocks.getBooking.mockRejectedValueOnce(new Error('見本の失敗'))
      render(vi.fn(), zeroBooking)
      await act(async () => undefined)
      await act(async () => undefined)
      expect(menuLine('見本 相談メニュー')?.textContent).toContain('—')
      expect(menuLine('見本 相談メニュー')?.textContent).not.toContain('¥0')
    })

    it('金額のある予約は読み込みを待たずに金額を出す', async () => {
      apiMocks.getBooking.mockReturnValueOnce(new Promise(() => undefined))
      render()
      await act(async () => undefined)
      expect(menuLine('秋の鹿肉コース')?.textContent).toContain('¥8,800')
    })
  })

  describe('予約・店舗を切り替えたとき', () => {
    const zero = (id: string, menu: string) => ({ ...BOOKING, id, price_at_booking: 0, menu_name: menu }) as typeof BOOKING
    const snap = (priceMode: string, name: string) => ({ version: 1, name, durationMinutes: 120, bufferAfterMinutes: 0, basePrice: 0, priceMode })
    const deferred = () => {
      let resolve!: (value: unknown) => void
      const promise = new Promise((done) => { resolve = done })
      return { promise, resolve }
    }
    function mount(booking: typeof BOOKING, accountId = 'account-1') {
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root: Root = createRoot(host)
      mounted.push({ root, host })
      const draw = (next: typeof BOOKING, account: string) => act(() => {
        root.render(<BookingDetailV8 booking={next} accountId={account} canOperate onClose={() => undefined} onCancel={() => undefined} detailHref="/booking/bookings/detail" />)
      })
      draw(booking, accountId)
      return { rerender: (next: typeof BOOKING, account = accountId) => draw(next, account) }
    }
    const line = (name: string) => [...document.querySelectorAll('dd')].find((el) => el.textContent?.includes(name))?.textContent ?? ''
    const settle = async () => { await act(async () => undefined); await act(async () => undefined) }

    it('同じ小窓で別の予約に切り替えた直後から、前の予約の料金の形を出さない', async () => {
      const second = deferred()
      apiMocks.getBooking
        .mockResolvedValueOnce({ booking: { historyTotal: 1, menuSnapshot: snap('inquiry', '見本 相談A') } })
        .mockReturnValueOnce(second.promise)
      const view = mount(zero('bk-a', '見本 相談A'))
      await settle()
      expect(line('見本 相談A')).toContain('お問い合わせ')
      view.rerender(zero('bk-b', '見本 体験B'))
      expect(line('見本 体験B')).not.toContain('お問い合わせ')
      expect(line('見本 体験B')).not.toContain('¥0')
      await act(async () => { second.resolve({ booking: { historyTotal: 2, menuSnapshot: snap('free', '見本 体験B') } }) })
      await settle()
      expect(line('見本 体験B')).toContain('無料')
    })

    it('別の予約に切り替えた直後は、前の予約の来店回数を出さない', async () => {
      const second = deferred()
      apiMocks.getBooking
        .mockResolvedValueOnce({ booking: { historyTotal: 7, menuSnapshot: snap('inquiry', '見本 相談A') } })
        .mockReturnValueOnce(second.promise)
      const view = mount(zero('bk-a', '見本 相談A'))
      await settle()
      expect(document.body.textContent).toContain('7回')
      view.rerender(zero('bk-b', '見本 体験B'))
      expect(document.body.textContent).not.toContain('7回')
      await act(async () => { second.resolve({ booking: { historyTotal: 2, menuSnapshot: snap('free', '見本 体験B') } }) })
      await settle()
      expect(document.body.textContent).toContain('2回')
    })

    it('前の予約の遅れて届いた応答は、切り替えた後の予約に使わない', async () => {
      const first = deferred()
      const second = deferred()
      apiMocks.getBooking.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
      const view = mount(zero('bk-a', '見本 相談A'))
      await act(async () => undefined)
      view.rerender(zero('bk-b', '見本 体験B'))
      await act(async () => { first.resolve({ booking: { historyTotal: 1, menuSnapshot: snap('inquiry', '見本 相談A') } }) })
      await settle()
      expect(line('見本 体験B')).not.toContain('お問い合わせ')
      await act(async () => { second.resolve({ booking: { historyTotal: 2, menuSnapshot: snap('free', '見本 体験B') } }) })
      await settle()
      expect(line('見本 体験B')).toContain('無料')
    })

    it('切り替えた後の読み込みに失敗したら、前の予約の料金の形ではなく「—」を出す', async () => {
      apiMocks.getBooking
        .mockResolvedValueOnce({ booking: { historyTotal: 1, menuSnapshot: snap('inquiry', '見本 相談A') } })
        .mockRejectedValueOnce(new Error('見本の失敗'))
      const view = mount(zero('bk-a', '見本 相談A'))
      await settle()
      expect(line('見本 相談A')).toContain('お問い合わせ')
      view.rerender(zero('bk-b', '見本 体験B'))
      await settle()
      expect(line('見本 体験B')).toContain('—')
      expect(line('見本 体験B')).not.toContain('お問い合わせ')
    })

    it('店舗を切り替えたら、同じ予約番号でも前の店舗の料金の形を使わない', async () => {
      const second = deferred()
      apiMocks.getBooking
        .mockResolvedValueOnce({ booking: { historyTotal: 1, menuSnapshot: snap('inquiry', '見本 相談A') } })
        .mockReturnValueOnce(second.promise)
      const view = mount(zero('bk-a', '見本 相談A'), 'account-1')
      await settle()
      expect(line('見本 相談A')).toContain('お問い合わせ')
      view.rerender(zero('bk-a', '見本 相談A'), 'account-2')
      expect(line('見本 相談A')).not.toContain('お問い合わせ')
      await act(async () => undefined)
      expect(apiMocks.getBooking).toHaveBeenLastCalledWith('account-2', 'bk-a')
    })
  })

  it('取り消すを押すと取消の口へ渡す', async () => {
    const { onCancel } = render()
    await act(async () => undefined)
    await act(async () => undefined)
    const cancel = [...document.querySelectorAll('button')].find((el) => el.textContent === '取り消す')
    await act(async () => {
      cancel!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
