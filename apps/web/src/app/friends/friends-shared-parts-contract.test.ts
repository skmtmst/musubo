// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyValue } from '@/components/shared/empty-value'

const fx = vi.hoisted(() => ({
  loading: false,
  candidatesLoading: false,
  error: '',
  candidateError: '',
  load: vi.fn(),
  loadCandidates: vi.fn(),
  data: null as null | Record<string, unknown>,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/duplicates',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/v8/friends/public/duplicates-use-duplicates-data/index', () => ({
  CANDIDATE_PAGE_SIZE: 50,
  formatRelative: () => '1分前',
  useDuplicatesData: () => ({
    loading: fx.loading,
    candidatesLoading: fx.candidatesLoading,
    error: fx.error,
    candidateError: fx.candidateError,
    statsFailure: null,
    data: fx.data,
    candidates: [],
    candidateTotal: 0,
    unfilteredCandidates: true,
    statusCounts: null,
    duplicateTotalText: '—',
    duplicateDetail: '配信実績の接続を待っています',
    lowConfidenceCount: null,
    query: '',
    status: '',
    page: 1,
    setQuery: vi.fn(),
    setStatus: vi.fn(),
    setPage: vi.fn(),
    clearFilters: vi.fn(),
    load: fx.load,
    loadCandidates: fx.loadCandidates,
    detect: vi.fn(),
    detecting: false,
  }),
}))

import DuplicatesPage from '@/app/duplicates/page'

beforeEach(() => {
  fx.loading = false
  fx.candidatesLoading = false
  fx.error = ''
  fx.candidateError = ''
  fx.data = {
    totalFollowing: 4,
    uniquePeople: 2,
    friendDups: 2,
    duplicateGroups: 2,
    wastedPerBroadcastYen: 0,
    msgUnitYen: 0,
    perAccount: [{ accountId: 'a', accountName: '本店', friends: 4, dups: 2, dupRate: 0.5 }],
  }
  fx.load.mockReset()
  fx.loadCandidates.mockReset()
})

afterEach(cleanup)

describe('重複検出の共通指標カードと未取得表示の実動作', () => {
  it('取れない数は「—」と共通KpiCardで描画し、登録行数を通数・金額として言い切らない', () => {
    expect(emptyValue('unknown')).toBe('—')
    const { container } = render(React.createElement(DuplicatesPage))

    expect(container.textContent).toContain('重複配信の削減')
    expect(container.textContent).toContain('—')
    for (const invented of ['余分な配信回数', '1配信あたり浪費', '重複ぶんの送信', '月10本']) {
      expect(container.textContent).not.toContain(invented)
    }
  })

  it('読込中は aria-busy を立て、取得失敗では再読込ボタンからやり直せる', () => {
    fx.candidatesLoading = true
    const { container, rerender } = render(React.createElement(DuplicatesPage))
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()

    fx.candidatesLoading = false
    fx.candidateError = 'network'
    rerender(React.createElement(DuplicatesPage))
    expect(container.textContent).toContain('読み込めませんでした')
    expect(container.textContent).not.toContain('集計の取得に失敗しました')
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    expect(fx.loadCandidates).toHaveBeenCalledTimes(1)
  })
})
