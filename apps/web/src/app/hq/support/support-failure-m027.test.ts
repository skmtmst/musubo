// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
  context: vi.fn(),
  create: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/support',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/tenant-access-context', () => ({ useTenantStatus: () => 'active' }))
vi.mock('@/components/shared/select', () => ({
  default: ({ 'aria-label': label, id, value, onChange, options }: {
    'aria-label'?: string
    id?: string
    value: string
    onChange: (value: string) => void
    options: Array<{ value: string; label: string }>
  }) =>
    React.createElement(
      'select',
      { id, 'aria-label': label, value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) },
      options.map((option) => React.createElement('option', { key: option.value, value: option.value }, option.label)),
    ),
}))
vi.mock('@/v8/hq/settings-nav', () => ({
  default: () => null,
  useHqSettingsFolderNav: () => undefined,
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      hqSupport: {
        ...actual.api.hqSupport,
        list: fx.list,
        context: fx.context,
        create: fx.create,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import HqSupportV8 from '@/v8/hq/support'

beforeEach(() => {
  fx.list.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.context.mockReset().mockResolvedValue({
    success: true,
    data: {
      kinds: [{ key: 'bug', label: '不具合' }],
      accounts: [{ id: 'acc-1', name: '店舗A' }],
      sender: { tenantName: 'テスト会社', name: '担当A', email: 'a@example.com', planLabel: '標準' },
    },
  })
  fx.create.mockReset()
})

afterEach(cleanup)

describe('統括お問い合わせの履歴・送信失敗表示と再試行', () => {
  it('履歴の読込失敗時は「履歴を読み込めませんでした」と再試行口を出し、押すと再読込する', async () => {
    fx.list.mockRejectedValueOnce(new Error('network error')).mockResolvedValueOnce({ success: true, data: [] })
    render(React.createElement(HqSupportV8))

    expect(await screen.findByText(/履歴を読み込めませんでした/)).toBeTruthy()
    const retryBtn = screen.getByRole('button', { name: 'もう一度読み込む' })
    fireEvent.click(retryBtn)
    await waitFor(() => expect(fx.list).toHaveBeenCalledTimes(2))
  })

  it('送信失敗時は生の内部文を出さず統括向け状態別案内を表示し、履歴を読み直す', async () => {
    fx.create.mockRejectedValueOnce(new ApiError(403, 'D1_ERROR forbidden leak'))
    const { container } = render(React.createElement(HqSupportV8))

    await waitFor(() => expect(fx.list).toHaveBeenCalledTimes(1))
    const kindSelect = container.querySelector('select') as HTMLSelectElement
    if (kindSelect) fireEvent.change(kindSelect, { target: { value: 'bug' } })
    const subjectInput = await screen.findByLabelText(/件名/)
    const bodyInput = screen.getByLabelText(/本文/)
    fireEvent.change(subjectInput, { target: { value: '接続の確認について' } })
    fireEvent.change(bodyInput, { target: { value: 'エラーが出ているため確認をお願いします。' } })

    const callsBeforeSend = fx.list.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: /送信する|送る/ }))

    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/統括の管理者に頼んでください/)).toBeTruthy()
    expect(container.textContent).not.toContain('D1_ERROR')
    await waitFor(() => expect(fx.list.mock.calls.length).toBeGreaterThan(callsBeforeSend))
  })
})
