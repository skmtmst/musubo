// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  fields: vi.fn(),
  folders: vi.fn(),
  create: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/tags/fields/new',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendFields: { ...actual.api.friendFields, list: fx.fields, create: fx.create },
      folders: { ...actual.api.folders, list: fx.folders },
    },
  }
})

import FieldNew from './field-new'

beforeEach(() => {
  fx.fields.mockReset()
  fx.folders.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.create.mockReset()
})

afterEach(cleanup)

it('既存項目の取得失敗と再読み込み中は「項目を作る」共通ボタンへ理由を渡す', async () => {
  let resolveRetry!: (value: { success: true; data: never[] }) => void
  fx.fields
    .mockRejectedValueOnce(new Error('load failed'))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve }))

  render(<FieldNew />)
  const retryButton = await screen.findByRole('button', { name: 'もう一度読み込む' })
  const createButton = screen.getByRole('button', { name: '項目を作る' }) as HTMLButtonElement
  expect(createButton.disabled).toBe(true)
  expect(createButton.getAttribute('aria-description')).toBe('既存の項目を読み直してから作成できます。')

  fireEvent.click(retryButton)
  await waitFor(() => {
    expect(createButton.disabled).toBe(true)
    expect(createButton.getAttribute('aria-description')).toBe('既存の項目を読み込んでいます。完了するまでお待ちください。')
    expect(createButton.getAttribute('title')).toBe('既存の項目を読み込んでいます。完了するまでお待ちください。')
  })

  await act(async () => { resolveRetry({ success: true, data: [] }) })
  await waitFor(() => expect(createButton.disabled).toBe(false))
})
