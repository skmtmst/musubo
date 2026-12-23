// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FormOptions } from '@line-crm/shared'
import type { FormRefs } from '@/components/forms/form-refs'

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [{ id: 't1', name: '会員' }] }) },
      friendFields: { ...actual.api.friendFields, list: async () => ({ success: true, data: [] }) },
      supportMarks: { ...actual.api.supportMarks, list: async () => ({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
    },
  }
})

import InlineActionList from '@/components/auto-replies/inline-action-list'
import { AfterTab } from '@/v8/form-edit/after-tab'

afterEach(cleanup)

describe('行うこと共通部品とフォーム後処理の統合', () => {
  it('自動応答の行うこと一覧は共通の行リストを描画する', async () => {
    const { container } = render(
      React.createElement(InlineActionList, {
        actions: [{ actionType: 'tag', config: { op: 'add', tagIds: ['t1'] } }],
        tags: [{ id: 't1', name: '会員' }],
        fields: [],
        marks: [],
        scenarios: [],
        vars: [],
        onChange: vi.fn(),
      }),
    )
    expect(await screen.findByRole('button', { name: 'タグを付ける「会員」' })).toBeTruthy()
    expect(container.querySelector('[data-action-list="true"]')).not.toBeNull()
  })

  it('フォーム後処理では旧タグ欄を出さず、既存のonSubmitTagIdを行へ取り込んで編集時に空へ戻す', () => {
    const onChangeOptions = vi.fn()
    const onChangeSubmitTag = vi.fn()
    const refs: FormRefs = {
      tags: [{ id: 'tag-legacy', name: '資料請求済み' }],
      templates: [],
      friendFields: [],
      scenarios: [],
      reminders: [],
      richMenus: [],
      marks: [],
    } as unknown as FormRefs
    const options: FormOptions = {
      thanksMessage: 'ありがとうございます',
      afterActions: [],
    } as FormOptions

    const { container } = render(
      React.createElement(AfterTab, {
        options,
        refs,
        onSubmitTagId: 'tag-legacy',
        onChangeOptions,
        onChangeSubmitTag,
      }),
    )

    expect(container.textContent).not.toContain('回答したときに付けるタグ')
    expect(container.textContent).toContain('資料請求済み')

    // 行メニューから削除すると旧値 onSubmitTagId もクリアされる
    const menuTrigger = screen.getByRole('button', { name: /操作/ })
    fireEvent.click(menuTrigger)
    fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
    fireEvent.click(screen.getByRole('button', { name: '削除する' }))
    expect(onChangeSubmitTag).toHaveBeenCalledWith('')
    expect(onChangeOptions).toHaveBeenCalledWith({ afterActions: [] })
  })
})
