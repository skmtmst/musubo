// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  style: 'restaurant',
  buttons: [
    { label: '予約する', feature: 'booking' },
    { label: 'お知らせ', feature: 'broadcasts' },
    { label: 'メニュー', feature: 'forms' },
    { label: 'クーポン', feature: 'coupons' },
    { label: 'スタンプ', feature: 'stamps' },
    { label: '地図', feature: 'location' },
    { label: '追加ボタン', feature: 'toString' },
  ],
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fx.accountId }) }))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/hooks/use-account-style', async (original) => ({
  ...await original<typeof import('@/hooks/use-account-style')>(),
  useAccountStyle: () => ({ data: { style: fx.style }, error: null, stale: false, status: 'ready', reload: vi.fn() }),
}))
vi.mock('@/v8/onboarding/public/use-starter-menu/index', () => ({
  useStarterMenu: () => ({ buttons: fx.buttons, loading: false, error: null, reload: vi.fn() }),
}))
vi.mock('@/lib/api/helpers/styles', () => ({
  styleApi: {
    starterSet: vi.fn(async () => ({ success: true, data: { definition: { items: [] } } })),
    starterItems: vi.fn(async () => ({ success: true, data: { items: [] } })),
    warnings: vi.fn(async () => ({ success: true, data: { items: [] } })),
  },
}))

import RichMenuSampleV8 from './sample'

beforeEach(() => {
  fx.accountId = 'acc-1'
  fx.style = 'restaurant'
  fx.buttons = [
    { label: '予約する', feature: 'booking' },
    { label: 'お知らせ', feature: 'broadcasts' },
    { label: 'メニュー', feature: 'forms' },
    { label: 'クーポン', feature: 'coupons' },
    { label: 'スタンプ', feature: 'stamps' },
    { label: '地図', feature: 'location' },
    { label: '追加ボタン', feature: 'toString' },
  ]
})

afterEach(() => cleanup())

describe('RichMenuSampleV8 選択範囲外・面番号超過・プロトタイプキー防御', () => {
  it('7個目のボタンでも面ラベルに undefined を出さず、ボタン数が少ないスタイルへ切り替わっても押したとき欄が消えない', () => {
    const view = render(<RichMenuSampleV8 />)

    // 7個目のボタン（feature: 'toString'）を選ぶ
    fireEvent.click(screen.getAllByRole('button', { name: '追加ボタン' })[0])
    expect(screen.getByText('押したとき（7 追加ボタン）')).toBeTruthy()
    expect(document.body.textContent).not.toContain('undefined')

    // ボタン数が2個だけの別アカウント・スタイルへ切り替える
    fx.accountId = 'acc-2'
    fx.style = 'lesson'
    fx.buttons = [
      { label: 'レッスン予約', feature: 'booking' },
      { label: 'お知らせ一覧', feature: 'broadcasts' },
    ]
    view.rerender(<RichMenuSampleV8 />)

    // 選択位置が範囲外のまま消えず、先頭ボタンのプレビューへ戻る
    expect(screen.getByText('押したとき（A レッスン予約）')).toBeTruthy()
  })
})

describe('RichMenuSampleV8 注意書きと表の状態・「…」の案内をそろえる', () => {
  it('警告の一覧が未設定と言っても、ボタンが使える（ready）なら注意書きを出さず、表の「使える」とそろえる', async () => {
    const { styleApi } = await import('@/lib/api/helpers/styles')
    vi.mocked(styleApi.warnings).mockResolvedValueOnce({ success: true, data: { items: [{ feature: 'booking', href: '/booking/menus' }] } } as never)
    fx.buttons = [{ label: '予約する', feature: 'booking', ready: true, destination: '予約用の回答フォーム' } as never, { label: 'お知らせ', feature: 'broadcasts', ready: true } as never]
    render(<RichMenuSampleV8 />)
    await screen.findAllByText('予約用の回答フォーム')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByText(/「予約する」のボタンの中身が決まっていません/)).toBeNull()
    expect(screen.getAllByText('使える').length).toBe(2)
  })

  it('行に「…」が無いときは、「…」から変えられるという案内を出さない', async () => {
    fx.buttons = [{ label: '予約する', feature: 'booking', ready: true } as never, { label: 'お知らせ', feature: 'broadcasts', ready: true } as never]
    render(<RichMenuSampleV8 />)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('button', { name: '予約するの操作' })).toBeNull()
    expect(screen.getByText('見本で入ったボタンです。')).toBeTruthy()
    expect(screen.queryByText(/行の「…」から変えられます/)).toBeNull()
  })
})

describe('RichMenuSampleV8 同じ機能のボタンが複数あるとき', () => {
  it('未設定のボタンだけを注意書きと見え方の印に出し、設定済みの同じ機能のボタンの名前を出さない', async () => {
    fx.buttons = [
      { label: '予約する', feature: 'booking', ready: true } as never,
      { label: '予約の確認と変更', feature: 'booking', ready: false } as never,
      { label: 'メニュー', feature: 'content', ready: true } as never,
    ]
    render(<RichMenuSampleV8 />)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.getByText(/「予約の確認と変更」のボタンの中身が決まっていません/)).toBeTruthy()
    expect(screen.queryByText(/「予約する」のボタンの中身が決まっていません/)).toBeNull()
    const marked = [...document.querySelectorAll('[data-warned]')].map((tile) => tile.getAttribute('aria-label'))
    expect(marked).toEqual(['予約の確認と変更'])
  })
})
