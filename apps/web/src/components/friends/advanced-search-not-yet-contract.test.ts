// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ list: vi.fn(), savedList: vi.fn() }))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shared/select', () => ({
  default: ({ options, value, onChange, 'aria-label': label, disabled }: { options: { value: string; label: string }[]; value: string; onChange: (value: string) => void; 'aria-label'?: string; disabled?: boolean }) =>
    React.createElement(
      'select',
      { 'aria-label': label, value, disabled, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => onChange(event.target.value) },
      options.map((option) => React.createElement('option', { key: option.value, value: option.value }, option.label)),
    ),
}))
vi.mock('@/lib/api/helpers/gap3', async (original) => ({
  ...await original<typeof import('@/lib/api/helpers/gap3')>(),
  memberRanksApi: { program: async () => ({ success: false, error: 'off' }) },
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: { ...actual.api.friends, list: fx.list },
      friendSavedViews: { ...actual.api.friendSavedViews, list: fx.savedList },
    },
  }
})

import AdvancedSearchDialog from './advanced-search-dialog'

const OR_LABELS = [
  '対応マーク',
  'シナリオ',
  'イベント予約',
  'カレンダー予約',
  '回答フォーム',
  '最終反応日',
  'リマインダ',
  'メモ',
  'ステータスメッセージ',
  '友だち登録日',
  'その他',
]

beforeEach(() => {
  fx.list.mockReset().mockResolvedValue({ success: true, data: { items: [], total: 5 } })
  fx.savedList.mockReset().mockResolvedValue({ success: true, items: [] })
})

afterEach(() => {
  cleanup()
  document.body.style.overflow = ''
})

describe('詳細条件のOR軸の表示と入力完了ゲート', () => {
  it('OR節に11軸すべてが並び、対応状況と対応マークが別の軸として扱われ、値が必要な軸は入力前だと追加できない', () => {
    render(
      React.createElement(AdvancedSearchDialog, {
        open: true,
        accountId: 'account-a',
        tags: [],
        fieldNames: [],
        marks: [{ id: 'm1', name: '要対応', color: '#ef4444' }],
        scenarios: [{ id: 'sc1', name: '来店後シナリオ' }],
        onClose: () => {},
        onApply: () => {},
        applied: null,
        initialSort: 'recent',
        initialLimit: 20,
        features: { savedSearch: true, marks: true, fields: true },
      }),
    )

    const dialog = screen.getByRole('dialog')
    const orHeading = within(dialog).getByText(/いずれか1つ以上満たす条件/)
    const orSection = orHeading.closest('section') as HTMLElement
    expect(orSection).not.toBeNull()

    for (const label of OR_LABELS) {
      expect(within(orSection).getByText(label)).toBeTruthy()
    }
    // 対応状況はOR節の対応マークとは別の条件軸として分離されている
    expect(within(orSection).queryByText('対応状況')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '＋ 対応状況' }))
    expect(within(dialog).getByLabelText('対応状況')).toBeTruthy()

    // 値が必須の軸（ステータスメッセージ）は空のままでは追加ボタンが押せず、値を入れると追加できる
    const statusInput = within(orSection).getByLabelText('ステータスメッセージの値')
    const statusRow = statusInput.closest('div')!.parentElement!
    const addButton = within(statusRow).getByRole('button', { name: '＋ 追加する' }) as HTMLButtonElement
    expect(addButton.disabled).toBe(true)

    fireEvent.change(statusInput, { target: { value: '常連客' } })
    expect(addButton.disabled).toBe(false)
    fireEvent.click(addButton)
    expect(within(dialog).getByText(/常連客/)).toBeTruthy()
  })
})
