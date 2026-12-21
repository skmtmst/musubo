// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A' }], loading: false }),
}))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready' as const, features: null, enabled: () => true }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  const empty = async () => ({ success: true, data: [] })
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: empty },
      friendFields: { ...actual.api.friendFields, list: empty },
      supportMarks: { ...actual.api.supportMarks, list: empty },
      scenarios: { ...actual.api.scenarios, list: empty },
      forms: { ...actual.api.forms, list: empty },
      friends: { ...actual.api.friends, previewSegment: async () => ({ success: true, data: { count: 0 } }) },
    },
  }
})

import { ConditionDialog } from './scenario-dialogs'

afterEach(cleanup)

describe('配信条件の窓の案内と追加ボタンの条件軸一致', () => {
  it('足せない軸を利用可能と書かず、案内の並びと名前がConditionBuilderの追加ボタンと一致する', () => {
    const { container } = render(
      React.createElement(ConditionDialog, {
        title: '配信条件',
        description: 'テスト',
        value: null,
        onSave: async () => {},
        onClose: () => {},
      }),
    )

    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).not.toContain('利用できる条件軸')

    const heading = within(dialog).getByRole('heading', { name: '足せる条件' })
    const section = heading.closest('section') as HTMLElement
    expect(section).not.toBeNull()

    const dialogAxisLabels = Array.from(section.querySelectorAll('span')).map((el) => el.textContent?.trim() ?? '')
    for (const missing of ['イベント予約', 'カレンダー予約', '共通情報', 'リマインダ', '担当者', '流入経路', '配信状況', '予約状況', '購入履歴']) {
      expect(dialogAxisLabels).not.toContain(missing)
      expect(section.textContent).not.toContain(missing)
    }

    // 「詳しい条件を編集」の中の ConditionBuilder の「条件を足す」窓に出る候補と並び・名前が一致する
    const details = container.querySelector('details') as HTMLDetailsElement
    fireEvent.click(details.querySelector('summary')!)
    fireEvent.click(within(details).getByRole('button', { name: '追加する条件を選択する' }))

    const pickerDialog = screen.getByRole('dialog', { name: '条件を選ぶ' })
    const builderAxisLabels = within(pickerDialog)
      .getAllByRole('radio')
      .map((el) => el.getAttribute('aria-label') ?? '')
      .filter(Boolean)

    expect(builderAxisLabels.length).toBeGreaterThan(0)
    expect(dialogAxisLabels).toEqual(builderAxisLabels)
  })
})
