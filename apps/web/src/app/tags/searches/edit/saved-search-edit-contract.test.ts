// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'
import { getPageAction } from '@/test-utils/page-action'

const mockState = vi.hoisted(() => ({
  marks: vi.fn(),
  scenarios: vi.fn(),
  create: vi.fn(),
  push: vi.fn(),
}))

const baseDetail = () => ({
  id: 's1',
  name: 'テスト検索',
  scope: 'friends' as const,
  conditions: {
    all: [
      { kind: 'mark', op: 'eq', value: 'mark-legacy' },
      { kind: 'scenario', op: 'eq', value: 'scenario-1' },
    ],
    any: [],
  },
  createdBy: 'staff-1',
  lineAccountId: 'a1',
  isShared: false,
  displayOrder: 0,
  createdAt: '2026-09-01T00:00:00.000Z',
  revision: 5,
  matchCount: 0,
  usedIn: [],
  canDelete: true,
  accountScope: { type: 'line_account' as const, id: 'a1' },
  owner: { id: 'staff-1', isCurrentUser: true },
  match: {
    total: 0,
    byChannel: { line: 0, mail: 0 },
    calculatedAt: '2026-09-27T00:00:00.000Z',
  },
})

vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))

vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    staff: { me: async () => ({ success: true, data: { role: 'owner' } }) },
    savedSearches: {
      detail: () => Promise.resolve({ success: true, data: baseDetail() }),
      list: () => Promise.resolve({
        success: true,
        items: [],
        summary: { total: 1, usedInBroadcasts: 0, zeroMatches: 1, callsThisMonth: 0 },
      }),
      update: () => Promise.resolve({ success: true, data: baseDetail() }),
      preview: () => Promise.resolve({
        success: true,
        data: { match: { total: 0, byChannel: { line: 0, mail: 0 }, calculatedAt: '2026-09-27T01:00:00.000Z' } },
      }),
      create: mockState.create,
      delete: () => Promise.resolve({ success: true, data: null }),
    },
    tags: { list: () => Promise.resolve({ success: true, data: [] }) },
    supportMarks: { list: mockState.marks },
    scenarios: { list: mockState.scenarios },
    friendFields: { list: () => Promise.resolve({ success: true, data: [] }) },
    forms: { list: () => Promise.resolve({ success: true, data: [] }) },
    operators: { list: () => Promise.resolve({ success: true, data: [] }) },
    featureSettings: {
      visibility: () => Promise.resolve({ success: true, data: { features: {} } }),
    },
  },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockState.push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams('id=s1'),
  usePathname: () => '/tags/searches/edit',
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'a1', selectedAccount: { id: 'a1', name: '店舗A' } }),
}))

vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready', features: { saved_searches: true }, enabled: () => true }),
}))

import SavedSearchEditPage from './page'

beforeEach(() => {
  mockState.marks.mockReset().mockResolvedValue({ success: true, data: [{ id: 'mark-1', name: '要連絡' }] })
  mockState.scenarios.mockReset().mockResolvedValue({ success: true, data: [{ id: 'scenario-1', name: '来店後' }, { id: 'scenario-2', name: '再来店' }] })
  mockState.create.mockReset()
  mockState.push.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('保存した検索の条件編集', () => {
  it('対応マークとシナリオを自由入力にせず候補から選べ、既存の未一覧IDも保持する', async () => {
    render(React.createElement(SavedSearchEditPage))
    await screen.findByRole('button', { name: '保存する' })

    const markPicker = screen.getByLabelText('対応マーク')
    expect(markPicker.tagName).toBe('BUTTON')
    expect(markPicker.textContent).not.toContain('mark-legacy')
    // 候補に無いIDは消さずに持ち、欄では選び直しを求める（値が空なら この文は出ない）。
    expect(markPicker.closest('[data-entity-picker-field]')?.textContent).toContain('対応マークは今は選べません')
    fireEvent.click(markPicker)
    expect(await screen.findByText('要連絡')).toBeTruthy()
    fireEvent.click(screen.getByText('要連絡'))

    await pickEntity('シナリオ', '再来店')
    expect(screen.getByText('再来店')).toBeTruthy()
  })

  it('複製の失敗は理由を出して画面に残り、成功時は複製先の編集画面へ移る', async () => {
    mockState.create
      .mockResolvedValueOnce({ success: false, error: '同じ名前の検索条件があります' })
      .mockResolvedValueOnce({ success: true, data: { id: 'copy-99' } })

    render(React.createElement(SavedSearchEditPage))
    await screen.findByRole('button', { name: '保存する' })

    fireEvent.click(getPageAction({ name: '複製して保存する' }))
    expect(await screen.findByText('同じ名前の検索条件があります')).toBeTruthy()
    expect(mockState.push).not.toHaveBeenCalled()

    fireEvent.click(getPageAction({ name: '複製して保存する' }))
    await waitFor(() => {
      expect(mockState.push).toHaveBeenCalledWith('/tags/searches/edit?id=copy-99')
    })
  })
})
