// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tag } from '@line-crm/shared'

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      templates: { ...actual.api.templates, list: async () => ({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
      reminders: { ...actual.api.reminders, list: async () => ({ success: true, data: [] }) },
      operators: { ...actual.api.operators, list: async () => ({ success: true, data: [] }) },
      friendFields: { ...actual.api.friendFields, list: async () => ({ success: true, data: [] }) },
    },
  }
})

import SingleFriendActions, { type FriendAction } from './single-friend-actions'

const TAGS: Tag[] = [
  { id: 't1', name: '会員', accountId: 'acc-1' } as unknown as Tag,
]

function hasAccessibleName(el: Element): boolean {
  if (el.getAttribute('aria-label')?.trim()) return true
  const labelledBy = el.getAttribute('aria-labelledby')?.trim()
  if (labelledBy && document.getElementById(labelledBy)?.textContent?.trim()) return true
  const id = el.getAttribute('id')
  if (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim()) return true
  if (el.closest('label')?.textContent?.trim()) return true
  return false
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(cleanup)

describe('個別操作の選択欄・入力欄の読み上げ名', () => {
  it.each<FriendAction>(['status', 'operator', 'template', 'scenario', 'tag', 'field', 'reminder'])(
    '%s 操作で描画されるすべての入力欄・選択欄に固有の読み上げ名がある',
    async (action) => {
      const { container } = render(
        React.createElement(SingleFriendActions, {
          friendId: 'f-1',
          friendName: '山田太郎',
          tags: TAGS,
          accountId: 'acc-1',
          onDone: vi.fn(),
          initialAction: action,
          hideActions: true,
        }),
      )

      const controls = [...container.querySelectorAll('input, select')]
      for (const control of controls) {
        expect(hasAccessibleName(control), `${action}: ${control.outerHTML}`).toBe(true)
      }

      if (action === 'status') {
        expect(screen.getByRole('button', { name: /対応状況/ })).toBeTruthy()
      } else if (action === 'template') {
        expect(screen.getByRole('button', { name: /テンプレート/ })).toBeTruthy()
      } else if (action === 'scenario') {
        expect(screen.getByRole('button', { name: /シナリオ/ })).toBeTruthy()
      } else if (action === 'tag') {
        expect(screen.getByRole('button', { name: /タグ/ })).toBeTruthy()
      } else if (action === 'reminder') {
        expect(screen.getByRole('button', { name: /リマインダ/ })).toBeTruthy()
      }
    },
  )
})
