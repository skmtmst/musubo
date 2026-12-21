// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Tag } from '@line-crm/shared'
import { TagEditForm } from '@/v8/tag-edit/edit-form'
import { getPageAction } from '@/test-utils/page-action'
import { afterEach, describe, expect, it, vi } from 'vitest'

const stableRouter = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => stableRouter }))
vi.mock('next/link', () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('@/lib/api', async (original: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await original()
  return {
    ...actual,
    api: {
      ...actual.api,
      commonActions: { ...actual.api.commonActions, resources: async () => ({ success: false, error: 'not configured' }) },
      tags: {
        ...actual.api.tags,
        list: async () => ({ success: true, data: [] }),
        retroactivePreview: async () => ({ success: true, data: { eligible: 2, alreadyGranted: 0, total: 2, previewToken: 'tok-1' } }),
      },
    },
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderForm(overrides?: Partial<React.ComponentProps<typeof TagEditForm>>) {
  const save = vi.fn(async () => true)
  const remove = vi.fn()
  const view = render(React.createElement(TagEditForm, {
    tag: { id: 'copy-source', name: '会員', status: 'active', linkedEnabled: false, isStarred: false, friendCount: 3 } as Tag,
    groups: [],
    dependencies: {
      friendCount: 3,
      referenceCounts: { broadcasts: 1, scenarios: 0, autoReplies: 0, forms: 0, savedSearches: 0, richMenus: 0, automations: 0, affiliateOffers: 0 },
      mileageImpact: { configured: false, self: 0, referrer: 0, multiplier: null },
      linkedActions: [],
    } as never,
    accountId: 'account-1',
    readOnly: false,
    conflict: false,
    compareBusy: false,
    onCompare: vi.fn(),
    onReloadLatest: vi.fn(),
    retroactiveReference: false,
    initialActions: [],
    saving: false,
    error: '',
    onCancel: vi.fn(),
    onSave: save,
    onDelete: remove,
    ...overrides,
  }))
  return { view, save, remove }
}

describe('タグ編集フォームの振る舞い', () => {
  it('友だち一覧の表示設定トグル・連動の案内・使っている所のリンクを描画する', () => {
    renderForm()
    const starredToggle = screen.getByRole('switch', { name: '友だち一覧に出す' })
    expect(starredToggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(starredToggle)
    expect(starredToggle.getAttribute('aria-checked')).toBe('true')
    expect(document.body.textContent).not.toContain('タグ一覧の星をクリック')

    expect(document.body.textContent).toContain('使っている所')
    expect(document.body.textContent).toContain('一斉配信')
    expect(document.body.textContent).toContain('1 件')
    expect(document.body.textContent).toContain('回答フォーム')
  })

  it('連動の説明とオン・オフ切替で注意文を確認できる', () => {
    renderForm()
    fireEvent.click(screen.getByRole('button', { name: 'タグ連動の説明' }))
    expect(document.body.textContent).toContain('手動付与・配信の絞り込み・シナリオの条件には使えます')
    expect(document.body.textContent).toContain('オフに戻すと、これ以降このタグが付いても連動は動きません')
    expect(document.body.textContent).toContain('すでに積んだマイルは取り消されません')
  })

  it('編集から同じタグを複製して作れる', () => {
    const { save, remove } = renderForm()
    const action = getPageAction({ name: '複製して作る', exact: true })
    expect(action.getAttribute('href')).toBe('/tags/new?copy=copy-source')
    expect(save).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('遡及反映がオフの通常保存では既存友だちへの反映フラグをfalseで送る', async () => {
    const { save } = renderForm()
    const nameInput = screen.getByDisplayValue('会員')
    fireEvent.change(nameInput, { target: { value: '会員改' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: '会員改' }), false))
  })
})
