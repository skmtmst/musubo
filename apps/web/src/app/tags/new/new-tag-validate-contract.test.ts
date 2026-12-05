// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import type { Tag } from '@line-crm/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TagEditForm } from '@/v8/tag-edit/edit-form'
import { getPageAction } from '@/test-utils/page-action'

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', loading: false }) }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      commonActions: { ...actual.api.commonActions, resources: async () => ({ success: false, error: 'not configured' }) },
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
      tagGroups: { ...actual.api.tagGroups, list: async () => ({ success: true, data: [] }) },
    },
  }
})

import { api } from '@/lib/api'
import NewTagPage from './page'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderCopyAction() {
  const save = vi.fn(), remove = vi.fn()
  render(React.createElement(TagEditForm, {
    tag: { id: 'copy-source', name: '会員', status: 'active', linkedEnabled: false } as Tag,
    groups: [], dependencies: null, accountId: 'account-1', readOnly: false, conflict: false, compareBusy: false,
    onCompare: vi.fn(), onReloadLatest: vi.fn(), retroactiveReference: false, initialActions: [], saving: false,
    error: '', onCancel: vi.fn(), onSave: save, onDelete: remove,
  }))
  return { action: getPageAction({ name: '複製して作る', exact: true }), save, remove }
}

describe('タグ作成の名前検査と導線', () => {
  it('タグの更新APIは版と星だけを受け取り、色を送らない', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const payload: Parameters<typeof api.tags.update>[1] = {
      lineAccountId: 'account-1',
      expectedVersion: 1,
      isStarred: false,
    }
    await api.tags.update('tag-1', payload)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body).toEqual({ lineAccountId: 'account-1', expectedVersion: 1, isStarred: false })
    expect('color' in body).toBe(false)
  })

  it('複製導線はV8作成画面へ進み、作成画面本体を描画する', async () => {
    const { action, save, remove } = renderCopyAction()
    expect(action.getAttribute('href')).toBe('/tags/new?copy=copy-source')
    expect(save).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()

    cleanup()
    const { container } = render(React.createElement(NewTagPage))
    expect(await screen.findByRole('textbox', { name: /タグ名/ })).toBeTruthy()
    expect(container.querySelector('[data-page-template="create"]')).not.toBeNull()
  })
})
