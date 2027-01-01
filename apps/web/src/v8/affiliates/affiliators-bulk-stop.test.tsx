// @vitest-environment happy-dom
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const state = vi.hoisted(() => ({
  accountId: 'account-a' as string | null,
  manage: true,
  affiliates: [] as Array<{
    id: string
    name: string
    code: string
    commissionRate: number
    isActive: boolean
    createdAt: string
    friendId: string | null
    folderId?: string | null
    pendingConversions?: number
  }>,
  pendingApprovals: [] as Array<{
    eventId: string
    affiliateId?: string
    affiliateName?: string
    friendName: string
    lineAccountId: string
    approvalStatus: 'pending'
    createdAt: string
  }>,
  failApprovals: false,
}))

const toastSpy = vi.hoisted(() => vi.fn())

const mocks = vi.hoisted(() => ({
  affiliatesList: vi.fn(),
  allReport: vi.fn(),
  settlementPreview: vi.fn(),
  approvalsList: vi.fn(),
  offersList: vi.fn(),
  folderList: vi.fn(),
  folderCreate: vi.fn(),
  archiveAffiliate: vi.fn(),
  updateAffiliate: vi.fn(),
}))

vi.mock('@/components/shared/toast', async (importOriginal: () => Promise<typeof import('@/components/shared/toast')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    notifyToast: (...args: unknown[]) => toastSpy(...args),
  }
})

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: mocks.folderList, create: mocks.folderCreate },
      affiliates: {
        ...actual.api.affiliates,
        list: mocks.affiliatesList,
        allReport: mocks.allReport,
        settlementPreview: mocks.settlementPreview,
        archive: mocks.archiveAffiliate,
        update: mocks.updateAffiliate,
      },
      affiliateOffers: { ...actual.api.affiliateOffers, list: mocks.offersList },
      conversionApprovals: { ...actual.api.conversionApprovals, list: mocks.approvalsList },
      accountSettings: { ...actual.api.accountSettings, getLinkBaseUrl: async () => ({ success: true, data: null }) },
    },
  }
})

vi.mock('next/link', () => ({
  default: ({ children, prefetch: _prefetch, replace: _replace, ...props }: React.ComponentProps<'a'> & { prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', props, children),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
}))

vi.mock('@/contexts/account-context', () => {
  const value = () => ({
    selectedAccountId: state.accountId,
    accounts: [
      { id: 'account-a', name: '本店' },
      { id: 'account-b', name: '二号店' },
    ],
    selectedAccount: { id: state.accountId, name: state.accountId === 'account-b' ? '二号店' : '本店' },
    loading: false,
  })
  return { useAccount: value, useOptionalAccount: value }
})

vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))

vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => (state.manage ? 'owner' : 'staff'), canManageRole: () => state.manage }
})

vi.mock('@/lib/admin-version-cache', () => ({ loadAdminVersionDetail: async () => ({ version: '2.7.0', deploy_env: 'staging' }) }))
vi.mock('@/lib/line-accounts-cache', () => ({
  loadLineAccounts: async () => ({
    success: true,
    data: [
      { id: 'account-a', name: '本店' },
      { id: 'account-b', name: '二号店' },
    ],
  }),
}))

import AffiliatesV8 from './affiliates'
import { resetReferralMarks } from './referral-marks'
import { resetUnconfirmedBulk } from './unconfirmed-bulk'
import { BULK_STOP_REQUEST_TIMEOUT_MS } from './bulk-stop'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeAffiliate(index: number, overrides: Partial<(typeof state.affiliates)[number]> = {}) {
  return {
    id: `af-${index}`,
    name: `紹介者${index}`,
    code: `code${index}`,
    commissionRate: 10,
    isActive: true,
    createdAt: '2026-09-01T00:00:00Z',
    friendId: null,
    ...overrides,
  }
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

beforeEach(() => {
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates')
  state.accountId = 'account-a'
  state.manage = true
  state.failApprovals = false
  state.affiliates = [
    makeAffiliate(1, { name: '田中紹介', code: 'tanaka' }),
    makeAffiliate(2, { name: '佐藤紹介', code: 'sato' }),
    makeAffiliate(3, { name: '鈴木紹介', code: 'suzuki' }),
  ]
  state.pendingApprovals = []
  verifiedStaffRole('owner')

  toastSpy.mockReset()
  mocks.folderList.mockReset().mockResolvedValue({ success: true, data: [] })
  mocks.folderCreate.mockReset().mockResolvedValue({
    success: true,
    data: { id: 'f-new', name: '新フォルダ', color: '#228b22', kind: 'affiliate', accountId: 'account-a', displayOrder: 0 },
  })
  mocks.affiliatesList.mockReset().mockImplementation(async () => ({ success: true, data: state.affiliates }))
  mocks.allReport.mockReset().mockImplementation(async () => ({
    success: true,
    data: state.affiliates.map((item, idx) => ({
      affiliateId: item.id,
      totalClicks: 10,
      totalConversions: 30 - idx,
      totalRevenue: 10000,
      confirmedReward: 1000,
      linkCount: 1,
      friendAdds: 3,
    })),
  }))
  mocks.settlementPreview.mockReset().mockResolvedValue({
    success: true,
    data: { totalAmount: 3000, conversionCount: 3, affiliates: [], periodFrom: '', periodTo: '' },
  })
  mocks.approvalsList.mockReset().mockImplementation(async () => {
    if (state.failApprovals) throw new Error('approvals unavailable')
    return { success: true, data: state.pendingApprovals }
  })
  mocks.offersList.mockReset().mockResolvedValue({ success: true, data: [] })
  mocks.archiveAffiliate.mockReset().mockResolvedValue({ success: true })
  mocks.updateAffiliate.mockReset().mockResolvedValue({ success: true })
})

afterEach(() => { resetReferralMarks(); resetUnconfirmedBulk() })
afterEach(() => {
  cleanup()
  verifiedStaffRole(null)
})

describe('紹介者のまとめて紹介を止める', () => {
  it('検索やページ送りで画面から見えなくなった人は選択から外し、黙って止めない', async () => {
    state.affiliates = Array.from({ length: 21 }, (_, idx) =>
      makeAffiliate(idx + 1, { name: `紹介者${String(idx + 1).padStart(2, '0')}`, code: `c${idx + 1}` }),
    )
    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '紹介者01を選ぶ' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '紹介者02を選ぶ' }))
    expect(screen.getByRole('region', { name: '選択中のまとめ操作' }).textContent).toContain('2人を選択中')

    // ページ送りで2ページ目へ移ると1ページ目の選択は消える
    const pager = screen.getByRole('navigation', { name: 'ページ送り' })
    fireEvent.click(within(pager).getByRole('button', { name: '次のページ' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '選択中のまとめ操作' })).toBeNull())

    // 2ページ目の1人を選んで検索で絞ると選択が消え、検索後の人だけが止まる
    fireEvent.click(screen.getByRole('checkbox', { name: '紹介者21を選ぶ' }))
    fireEvent.change(screen.getByPlaceholderText('名前・紹介コードで探す'), { target: { value: '紹介者03' } })
    await waitFor(() => expect(screen.queryByRole('region', { name: '選択中のまとめ操作' })).toBeNull())

    fireEvent.click(screen.getByRole('checkbox', { name: '紹介者03を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' })
    expect(dialog.textContent).toContain('紹介者03')
    expect(dialog.textContent).not.toContain('紹介者01')
    expect(dialog.textContent).not.toContain('紹介者21')

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-3'])
  })

  it('承認待ちの成果がある人と停止中の人は対象から外し、確認窓に人数・名前・停止時の実際の動きを出す', async () => {
    state.affiliates = [
      makeAffiliate(1, { name: '田中紹介', isActive: true }),
      makeAffiliate(2, { name: '佐藤紹介', isActive: true }),
      makeAffiliate(3, { name: '鈴木紹介', isActive: true }),
      makeAffiliate(4, { name: '高橋紹介', isActive: false }),
    ]
    state.pendingApprovals = [
      {
        eventId: 'ev-1',
        affiliateId: 'af-3',
        affiliateName: '鈴木紹介',
        friendName: '友だちA',
        lineAccountId: 'account-a',
        approvalStatus: 'pending',
        createdAt: '2026-10-01T00:00:00Z',
      },
    ]

    render(<AffiliatesV8 />)
    await flush()

    // 全選択でも承認待ちの鈴木紹介・停止中の高橋紹介は入らない
    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    const bar = screen.getByRole('region', { name: '選択中のまとめ操作' })
    expect(bar.textContent).toContain('2人を選択中')
    expect((screen.getByRole('checkbox', { name: '鈴木紹介を選ぶ' }) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('checkbox', { name: '高橋紹介を選ぶ' }) as HTMLInputElement).checked).toBe(false)

    fireEvent.click(within(bar).getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })
    expect(dialog.textContent).toContain('田中紹介、佐藤紹介')
    expect(dialog.textContent).toContain('鈴木紹介')
    expect(dialog.textContent).toContain('停止の案内')
    expect(dialog.textContent).toContain('これまでの成果・報酬・支払いの記録は残ります')
    expect(dialog.textContent).toContain('止めている間は、すでに紹介した友だちの購入も成果になりません')
    expect(dialog.textContent).toContain('再開しても止めていた間の分はさかのぼって付きません')

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1', 'af-2'])
    expect(mocks.archiveAffiliate.mock.calls[0]?.[1]).toEqual({
      mode: 'pause',
      requireNoPendingConversions: true,
    })
  })

  it('一覧APIの pendingConversions が正の人も対象から外し、窓を開いた後に承認待ちが増えて 409 が返った人も止めない', async () => {
    // 成果承認一覧が空でも、一覧APIが返した pendingConversions（承認状態が空の行や紹介コードのみの行を含む）で除外する
    state.affiliates = [
      makeAffiliate(1, { name: '田中紹介', pendingConversions: 0 }),
      makeAffiliate(2, { name: '佐藤紹介', pendingConversions: 0 }),
      makeAffiliate(3, { name: '鈴木紹介', pendingConversions: 1 }),
    ]
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') return { success: true }
      throw new ApiError(409, '承認待ちの成果が 2 件あるため止めていません', 'PENDING_CONVERSIONS_EXIST', {
        pendingConversions: 2,
      })
    })

    render(<AffiliatesV8 />)
    await flush()

    expect((screen.getByRole('checkbox', { name: '鈴木紹介を選ぶ' }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })
    expect(dialog.textContent).toContain('鈴木紹介')

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })

    expect(dialog.textContent).toContain('佐藤紹介')
    expect(dialog.textContent).toContain('承認待ちの成果が 2 件あるため止めていません')
    expect(dialog.textContent).not.toContain('止める対象（0 人）')
    expect(within(dialog).queryByRole('button', { name: 'もう一度' })).toBeNull()
  })

  it('確認窓を開いたあとに裏の再取得で停止済みに変わった人を黙って止めず、最新の対象で確かめ直す', async () => {
    render(<AffiliatesV8 />)
    await flush()

    let releaseFolderReload!: (value: { success: true; data: never[] }) => void
    mocks.folderList.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFolderReload = resolve
        }),
    )

    // フォルダ追加後の再取得（reloadFolders → loadList）を reloadFolders で一旦待たせる
    fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加', exact: true }))
    const folderDialog = await screen.findByRole('dialog')
    fireEvent.change(within(folderDialog).getByRole('textbox'), { target: { value: '新フォルダ' } })
    fireEvent.click(within(folderDialog).getByRole('button', { name: /追加|作成|保存/ }))
    await waitFor(() => expect(releaseFolderReload).toBeTypeOf('function'))

    // 一覧が見えている間に2人を選んで確認窓を開く
    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '佐藤紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })

    // 窓が開いている間に裏の一覧再読込が完了し、佐藤紹介がすでに停止中へ変わる
    state.affiliates = [
      makeAffiliate(1, { name: '田中紹介', isActive: true }),
      makeAffiliate(2, { name: '佐藤紹介', isActive: false }),
      makeAffiliate(3, { name: '鈴木紹介', isActive: true }),
    ]
    await act(async () => {
      releaseFolderReload({ success: true, data: [] })
    })
    await flush()

    // そのまま確定を押しても1件も送らず、最新の対象（田中紹介 1人）で再確認を求める
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    expect(mocks.archiveAffiliate).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('alert').textContent).toContain('変わりました')
    expect(screen.getByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' }).textContent).toContain('田中紹介')

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1'])
  })

  it('窓を開いた後に対象が外れたら、確定を押しても送らず最新の対象で再確認を求める', async () => {
    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '佐藤紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })

    // 窓が開いている間に佐藤紹介のチェックが外れた状況を再現
    fireEvent.click(screen.getByRole('checkbox', { name: '佐藤紹介を選ぶ' }))
    await flush()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    // 選んだ時点の対象（2人）と今の対象（1人）が違うため、1件も送らず警告を出す
    expect(mocks.archiveAffiliate).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('alert').textContent).toContain('変わりました')
    expect(screen.getByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' }).textContent).toContain('田中紹介')

    // 今の対象（田中紹介 1人）を確かめてもう一度押すと、田中紹介だけ送る
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1'])
  })

  it('一部だけ失敗した時は誰がなぜ止められなかったかを窓と閉じた後の画面に残す', async () => {
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') return { success: true }
      if (id === 'af-2') throw new ApiError(403, 'この紹介者を止める権限がありません')
      return { success: false, error: '停止条件を確認してください' }
    })

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '3 人の紹介をまとめて止めますか？' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })

    expect(within(dialog).getByRole('alert').textContent).toContain('1 人を止めました。2 人は止められませんでした')
    expect(dialog.textContent).toContain('佐藤紹介')
    expect(dialog.textContent).toContain('この紹介者を止める権限がありません')
    expect(dialog.textContent).toContain('鈴木紹介')
    expect(dialog.textContent).toContain('停止条件を確認してください')

    // 窓を閉じて一覧を再読込したあとも、誰がなぜ失敗したかが画面に残る
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await flush()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.body.textContent).toContain('佐藤紹介')
    expect(document.body.textContent).toContain('この紹介者を止める権限がありません')
    expect(document.body.textContent).toContain('鈴木紹介')
    expect(document.body.textContent).toContain('停止条件を確認してください')
  })

  it('通信失敗・時間切れ・5xxでは残りの紹介者へ送らず「止まったか確認できない」に分け、再読込で停止中なら「止めた」へ更新して帯を消す', async () => {
    state.affiliates = [
      makeAffiliate(1, { name: '田中紹介', code: 'tanaka' }),
      makeAffiliate(2, { name: '佐藤紹介', code: 'sato' }),
      makeAffiliate(3, { name: '鈴木紹介', code: 'suzuki' }),
      makeAffiliate(4, { name: '高橋紹介', code: 'takahashi' }),
    ]
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') return { success: true }
      if (id === 'af-2') throw new ApiError(403, 'この紹介者を止める権限がありません')
      if (id === 'af-3') throw new Error('通信できませんでした。接続を確かめて、もう一度お試しください。')
      return { success: true }
    })

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '4 人の紹介をまとめて止めますか？' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })

    // 3人目の通信不明で直ちに止まり、4人目（af-4）は送信しない
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1', 'af-2', 'af-3'])

    const currentDialog = screen.getByRole('alertdialog')
    const alertText = within(currentDialog).getByRole('alert').textContent ?? ''
    expect(alertText).toContain('済み 1 人')
    expect(alertText).toContain('止められなかった 1 人')
    expect(alertText).toContain('止まったか確認できない 1 人')
    expect(alertText).toContain('していない 1 人')
    expect(alertText).toContain('鈴木紹介（suzuki）')
    expect(alertText).toContain('高橋紹介')
    expect(alertText).toContain('一覧を読み直')
    expect(alertText).not.toContain('もう一度押すと')
    expect(currentDialog.textContent).not.toContain('止める対象（0 人）')
    expect(within(currentDialog).queryByRole('button', { name: 'もう一度' })).toBeNull()

    expect(currentDialog.textContent).toContain('止まったか確認できない紹介者（1 人）')
    expect(currentDialog.textContent).toContain('止められなかった紹介者（1 人）')
    expect(currentDialog.textContent).toContain('していない紹介者（1 人）')

    // 閉じた時点でサーバー側でもまだ計測中のままなら、帯に「止まったか確認できない」が残る
    fireEvent.click(within(currentDialog).getByRole('button', { name: '閉じる' }))
    await flush()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.body.textContent).toContain('止まったか確認できない 1 人')
    expect(document.body.textContent).toContain('鈴木紹介（suzuki）')

    // その後サーバーで鈴木紹介が実際には停止済みになっており、一覧を読み直すと「止まったか確認できない」から消えて「済み 2 人」に更新される
    state.affiliates = state.affiliates.map((item) =>
      item.id === 'af-1' || item.id === 'af-3' ? { ...item, isActive: false } : item,
    )
    fireEvent.click(screen.getByRole('button', { name: '一覧を読み直す' }))
    await flush()
    expect(document.body.textContent).toContain('済み 2 人')
    expect(document.body.textContent).not.toContain('止まったか確認できない 0 人')
    expect(document.body.textContent).not.toContain('止まったか確認できない')
  })

  it('1人だけの503でサーバー側では停止済みだった場合、一覧の再読込で「止めた」と確認して失敗や不明の帯を残さない', async () => {
    state.affiliates = [makeAffiliate(1, { name: '田中紹介', code: 'tanaka' })]
    mocks.archiveAffiliate.mockImplementation(async () => {
      // サーバー側では停止が完了したが応答だけ 503 になったケース
      state.affiliates = [makeAffiliate(1, { name: '田中紹介', code: 'tanaka', isActive: false })]
      throw new ApiError(503, 'Service Unavailable')
    })

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    await flush()

    // 再読込で停止中と確認されるため、失敗の帯も不明の帯も残らない
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.body.textContent).not.toContain('紹介を止められなかった人がいます')
    expect(document.body.textContent).not.toContain('止まったか確認できない')
    expect(screen.getByText('田中紹介').closest('tr')?.textContent).toContain('停止中')
  })

  it('返事を待つ間に店を切り替えて戻っても、同じ人を選び直せない。返事の後の一覧で分かったら選べる', async () => {
    let fail!: () => void
    mocks.archiveAffiliate.mockImplementation(() => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('Failed to fetch')) }))
    const view = render(<AffiliatesV8 />)
    await flush()
    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'まとめて止める' }))
    await flush()
    for (const account of ['account-b', 'account-a']) {
      state.accountId = account
      view.rerender(<AffiliatesV8 />)
      await flush()
    }
    expect(screen.getByRole('checkbox', { name: '佐藤紹介を選ぶ' })).toBeTruthy()
    const tanaka = () => screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }) as HTMLInputElement
    expect(tanaka().disabled).toBe(true)
    await act(async () => { fail() })
    await flush()
    expect(tanaka().disabled).toBe(false)
    expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(1)
  })

  it.each(['時間切れ', '残りを止める'] as const)('%s で待つのをやめても、元の送信の返事が来るまでは一覧で計測中と分かっても送り直せない', async (how) => {
    let answer!: (value: unknown) => void
    let fail!: (cause: Error) => void
    mocks.archiveAffiliate.mockImplementation(() => new Promise((resolve, reject) => { answer = resolve; fail = reject }))
    render(<AffiliatesV8 />)
    await flush()
    const tanaka = () => screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }) as HTMLInputElement
    const sendAndGiveUp = async () => {
      fireEvent.click(tanaka())
      fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
      const dialog = await screen.findByRole('alertdialog')
      if (how === '時間切れ') vi.useFakeTimers()
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' })) })
      if (how === '時間切れ') {
        await act(async () => { await vi.advanceTimersByTimeAsync(BULK_STOP_REQUEST_TIMEOUT_MS + 50) })
        vi.useRealTimers()
      } else await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '残りを止める' })) })
      await flush()
      expect(within(dialog).getByRole('alert').textContent).toContain('止まったか確認できない 1 人')
      fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
      await flush()
    }
    const readsBefore = mocks.affiliatesList.mock.calls.length
    await sendAndGiveUp()
    expect(mocks.affiliatesList.mock.calls.length).toBeGreaterThan(readsBefore)
    expect(tanaka().disabled).toBe(true)

    /* 1人ずつの窓も同じ印を見る。 */
    fireEvent.click(screen.getByRole('button', { name: /田中紹介.*操作/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: '紹介を止める' }))
    const single = await screen.findByRole('dialog')
    await within(single).findByText(/返事を待っています/)
    expect((within(single).getByRole('button', { name: '紹介を止める' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(single).getByRole('button', { name: 'キャンセル' }))
    await flush()
    expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(1)

    /* 遅れて「届いたか分からない」と返ったら、その後の一覧で確かめてから選べる。 */
    await act(async () => { fail(new TypeError('Failed to fetch')) })
    await flush()
    expect(tanaka().disabled).toBe(false)

    /* 遅れて「止めた」と返ったら、一覧を読み直して停止中と出す。 */
    await sendAndGiveUp()
    expect(tanaka().disabled).toBe(true)
    state.affiliates = state.affiliates.map((item) => item.id === 'af-1' ? { ...item, isActive: false } : item)
    await act(async () => { answer({ success: true }) })
    await flush()
    expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: /田中紹介.*操作/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: '紹介を再開する' }))
    const resume = within(await screen.findByRole('dialog')).getByRole('button', { name: '紹介を再開する' }) as HTMLButtonElement
    expect(resume.disabled).toBe(false)
  })

  it('一部だけ失敗した後の確認窓では、題の人数も残りの対象人数と一致する', async () => {
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') return { success: true }
      if (id === 'af-2') throw new ApiError(403, JSON.stringify({ error: 'この紹介者を止める権限がありません' }))
      return { success: false, error: '一時的に処理できませんでした' }
    })

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '3 人の紹介をまとめて止めますか？' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })

    expect(screen.queryByRole('alertdialog', { name: '3 人の紹介をまとめて止めますか？' })).toBeNull()
    const updatedDialog = screen.getByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })
    expect(updatedDialog.textContent).toContain('止める対象（2 人）')
    expect(updatedDialog.textContent).toContain('佐藤紹介、鈴木紹介')
  })

  it('実行の途中で店が切り替わったら、残りの紹介者には送らない', async () => {
    let releaseFirst!: () => void
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
      }
      return { success: true }
    })

    const view = render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '佐藤紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })

    act(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    await waitFor(() => expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(1))

    // 1人目の通信中に店Bへ切り替わり、店Bの一覧読込も完了する
    state.accountId = 'account-b'
    state.affiliates = [makeAffiliate(9, { name: '二号店の紹介者' })]
    view.rerender(<AffiliatesV8 />)
    await flush()
    await act(async () => {
      releaseFirst()
    })
    await flush()

    // 2人目（af-2）には送られず、店Bの画面に前の店の失敗帯も出さない
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1'])
    expect(document.body.textContent).not.toContain('紹介を止められなかった人がいます')
    expect(toastSpy).toHaveBeenCalledTimes(1)
    const toastText = String(toastSpy.mock.calls[0]?.[0] ?? '')
    expect(toastText).toContain('「本店」')
    expect(toastText).toContain('済み 1 人')
    expect(toastText).not.toContain('止められなかった 0 人')
    expect(toastText).not.toContain('止まったか確認できない 0 人')
    expect(toastText).toContain('していない 1 人')
    expect(toastText).not.toContain('一覧を読み直します')
  })

  it('本店から二号店へ切り替えて本店へ戻しても、閉じた窓の続きは送らない', async () => {
    let releaseFirst!: () => void
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
      }
      return { success: true }
    })

    const view = render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '3 人の紹介をまとめて止めますか？' })

    act(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    await waitFor(() => expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(1))

    // 本店 → 二号店 → 本店 と戻す
    state.accountId = 'account-b'
    view.rerender(<AffiliatesV8 />)
    await flush()
    state.accountId = 'account-a'
    view.rerender(<AffiliatesV8 />)
    await flush()
    expect(screen.queryByRole('alertdialog')).toBeNull()

    await act(async () => {
      releaseFirst()
    })
    await flush()

    // 世代番号が進んでいるため、2人目・3人目は送られない
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1'])
    expect(toastSpy).toHaveBeenCalledTimes(1)
    expect(String(toastSpy.mock.calls[0]?.[0] ?? '')).toContain('していない 2 人')
  })

  it('店切替後に進行中の通信が失敗または通信不明で返っても、次の店の画面を汚さず4分類と失敗理由を知らせに残す', async () => {
    let rejectSecond!: (error: unknown) => void
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') throw new ApiError(403, 'この紹介者を止める権限がありません')
      if (id === 'af-2') {
        return new Promise((_, reject) => {
          rejectSecond = reject
        })
      }
      return { success: true }
    })

    const view = render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '3 人の紹介をまとめて止めますか？' })

    act(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    await waitFor(() => expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(2))

    state.accountId = 'account-b'
    state.affiliates = [makeAffiliate(9, { name: '二号店の紹介者' })]
    view.rerender(<AffiliatesV8 />)
    await flush()

    await act(async () => {
      rejectSecond(new Error('通信できませんでした。'))
    })
    await flush()

    // 3人目は送られず、2人目は「していない」ではなく「止まったか確認できない」、1人目の403理由も消えない
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1', 'af-2'])
    expect(document.body.textContent).not.toContain('佐藤紹介')
    const toastText = String(toastSpy.mock.calls[0]?.[0] ?? '')
    expect(toastText).toContain('「本店」')
    expect(toastText).not.toContain('済み 0 人')
    expect(toastText).toContain('止められなかった 1 人')
    expect(toastText).toContain('田中紹介')
    expect(toastText).toContain('この紹介者を止める権限がありません')
    expect(toastText).toContain('止まったか確認できない 1 人')
    expect(toastText).toContain('佐藤紹介')
    expect(toastText).toContain('していない 1 人')
  })

  it('店切替後に進行中の最後の1件が 403 で失敗して返っても、次の店の帯や選択を汚さず知らせだけ出す', async () => {
    let rejectOnly!: (error: unknown) => void
    mocks.archiveAffiliate.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectOnly = reject
        }),
    )

    const view = render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' })

    act(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    await waitFor(() => expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(1))

    state.accountId = 'account-b'
    state.affiliates = [makeAffiliate(9, { name: '二号店の紹介者' })]
    view.rerender(<AffiliatesV8 />)
    await flush()

    await act(async () => {
      rejectOnly(new ApiError(403, 'この紹介者を止める権限がありません'))
    })
    await flush()

    expect(document.body.textContent).not.toContain('紹介を止められなかった人がいます')
    expect(document.body.textContent).not.toContain('田中紹介')
    const toastText = String(toastSpy.mock.calls[0]?.[0] ?? '')
    expect(toastText).toContain('「本店」')
    expect(toastText).toContain('止められなかった 1 人')
    expect(toastText).toContain('田中紹介')
    expect(toastText).toContain('この紹介者を止める権限がありません')
  })

  it('1人あたりの通信が上限時間を超えたら「止まったか確認できない」に分け、残りには送らず止められる状態に戻す', async () => {
    mocks.archiveAffiliate.mockImplementation(() => new Promise(() => {}))

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '佐藤紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })

    vi.useFakeTimers()
    try {
      act(() => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
      })
      expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(BULK_STOP_REQUEST_TIMEOUT_MS + 50)
      })
    } finally {
      vi.useRealTimers()
    }
    await flush()

    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1'])
    expect(within(dialog).getByRole('alert').textContent).toContain('止まったか確認できない 1 人')
    expect(within(dialog).getByRole('alert').textContent).toContain('していない 1 人')
    expect(within(dialog).getByRole('button', { name: '閉じる' }).hasAttribute('disabled')).toBe(false)
  })

  it('実行の途中で裏の再読込によりすでに停止中になっていた人は、失敗に数えず「すでに止まっていた」と分ける', async () => {
    let releaseFolderReload!: (value: { success: true; data: never[] }) => void
    let releaseFirstArchive!: () => void
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') {
        await new Promise<void>((resolve) => {
          releaseFirstArchive = resolve
        })
        return { success: true }
      }
      throw new ApiError(403, 'この紹介者を止める権限がありません')
    })

    render(<AffiliatesV8 />)
    await flush()

    mocks.folderList.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFolderReload = resolve
        }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加', exact: true }))
    const folderDialog = await screen.findByRole('dialog')
    fireEvent.change(within(folderDialog).getByRole('textbox'), { target: { value: '新フォルダ' } })
    fireEvent.click(within(folderDialog).getByRole('button', { name: /追加|作成|保存/ }))
    await waitFor(() => expect(releaseFolderReload).toBeTypeOf('function'))

    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '3 人の紹介をまとめて止めますか？' })

    act(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    await waitFor(() => expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(1))

    // 1人目の通信中に裏の一覧再読込が完了し、2人目（佐藤紹介）がすでに停止中になる
    state.affiliates = [
      makeAffiliate(1, { name: '田中紹介', isActive: true }),
      makeAffiliate(2, { name: '佐藤紹介', isActive: false }),
      makeAffiliate(3, { name: '鈴木紹介', isActive: true }),
    ]
    await act(async () => {
      releaseFolderReload({ success: true, data: [] })
    })
    await flush()
    await act(async () => {
      releaseFirstArchive()
    })
    await flush()

    // 2人目は送信されず、失敗（1人：鈴木紹介のみ）にも数えられない
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1', 'af-3'])
    expect(dialog.textContent).toContain('止められなかった紹介者（1 人）')
    expect(dialog.textContent).toContain('すでに止まっていた紹介者（1 人）')
    expect(dialog.textContent).toContain('佐藤紹介')
  })

  it('返事が返らない間も「残りを止める」で中断でき、店を切り替えれば次の店でまとめて止められる', async () => {
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') {
        // 永遠に返らない通信を再現
        return new Promise(() => {})
      }
      return { success: true }
    })

    const view = render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '佐藤紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })

    act(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    await waitFor(() => expect(mocks.archiveAffiliate).toHaveBeenCalledTimes(1))

    // 「残りを止める」で中断でき、1人目は確認できない・2人目はしていないとして閉じられる
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '残りを止める' }))
    })
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1'])
    expect(within(dialog).getByRole('alert').textContent).toContain('止まったか確認できない 1 人')
    expect(within(dialog).getByRole('alert').textContent).toContain('していない 1 人')

    // 二号店へ移ったときも前の店の処理中状態を引きずらず実行できる
    state.accountId = 'account-b'
    state.affiliates = [makeAffiliate(9, { name: '二号店の紹介者' })]
    view.rerender(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '二号店の紹介者を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const secondDialog = await screen.findByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' })
    await act(async () => {
      fireEvent.click(within(secondDialog).getByRole('button', { name: 'まとめて止める' }))
    })
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1', 'af-9'])
  })

  it('404と403が混ざった再試行では404の人へ再送せず、理由が空の400でも同じ文言を繰り返さない', async () => {
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') throw new ApiError(404, 'API error: 404')
      if (id === 'af-2') throw new ApiError(403, 'この紹介者を止める権限がありません')
      throw new ApiError(400, 'API error: 400')
    })

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: 'このページの全員を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '3 人の紹介をまとめて止めますか？' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })

    // 404 の田中紹介は再試行対象から外れるため、残りの対象は 2 人になる
    const updatedDialog = screen.getByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })
    expect(updatedDialog.textContent).not.toContain('鈴木紹介：紹介を止められませんでした')

    mocks.archiveAffiliate.mockResolvedValue({ success: true })
    await act(async () => {
      fireEvent.click(within(updatedDialog).getByRole('button', { name: 'もう一度' }))
    })
    await flush()
    // 再試行では af-1（404）を送らず、af-2 と af-3 だけ送る。af-1 が止まっていないことは窓と閉じた後の帯に残る
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1', 'af-2', 'af-3', 'af-2', 'af-3'])
    const remainingDialog = screen.getByRole('alertdialog', { name: '紹介をまとめて止めますか？' })
    expect(remainingDialog.textContent).toContain('2 人を止めました。1 人は止められませんでした')
    expect(remainingDialog.textContent).toContain('田中紹介')
    expect(within(remainingDialog).queryByRole('button', { name: 'もう一度' })).toBeNull()

    fireEvent.click(within(remainingDialog).getByRole('button', { name: '閉じる' }))
    await flush()
    expect(document.body.textContent).toContain('紹介を止められなかった人がいます（1 人）')
    expect(document.body.textContent).toContain('田中紹介')
  })

  it('承認待ち409の人と一時エラー403の人が混ざり、やり直しで403の人だけ成功しても409の人の未停止記録を消さない', async () => {
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') {
        throw new ApiError(409, '承認待ちの成果が 1 件あるため止めていません', 'PENDING_CONVERSIONS_EXIST', {
          pendingConversions: 1,
        })
      }
      throw new ApiError(403, 'この紹介者を止める権限がありません')
    })

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '佐藤紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '2 人の紹介をまとめて止めますか？' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })

    const retryDialog = screen.getByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' })
    expect(retryDialog.textContent).toContain('止める対象（1 人）')
    expect(retryDialog.textContent).toContain('佐藤紹介')
    expect(retryDialog.textContent).toContain('田中紹介')

    mocks.archiveAffiliate.mockResolvedValue({ success: true })
    await act(async () => {
      fireEvent.click(within(retryDialog).getByRole('button', { name: 'もう一度' }))
    })
    await flush()

    // 佐藤だけ停止され、止まっていない田中の記録が窓にも閉じた後の帯にも残る
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1', 'af-2', 'af-2'])
    const afterRetryDialog = screen.getByRole('alertdialog', { name: '紹介をまとめて止めますか？' })
    expect(afterRetryDialog.textContent).toContain('1 人を止めました。1 人は止められませんでした')
    expect(afterRetryDialog.textContent).toContain('田中紹介')
    expect(afterRetryDialog.textContent).toContain('承認待ちの成果が 1 件あるため止めていません')
    expect(afterRetryDialog.textContent).not.toContain('止める対象（0 人）')
    expect(within(afterRetryDialog).queryByRole('button', { name: 'もう一度' })).toBeNull()

    fireEvent.click(within(afterRetryDialog).getByRole('button', { name: '閉じる' }))
    await flush()
    expect(document.body.textContent).toContain('紹介を止められなかった人がいます（1 人）')
    expect(document.body.textContent).toContain('田中紹介（承認待ちの成果が 1 件あるため止めていません）')
  })

  it('再試行で全員が停止できたときは完了トーストを1件だけ出し、余分な保存トーストを重ねない', async () => {
    mocks.archiveAffiliate.mockRejectedValueOnce(new ApiError(403, '一時的に拒否されました'))

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })

    toastSpy.mockClear()
    mocks.archiveAffiliate.mockResolvedValueOnce({ success: true })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'もう一度' }))
    })
    await flush()

    expect(screen.queryByRole('alertdialog')).toBeNull()
    const messages = toastSpy.mock.calls.map((call) => String(call[0] ?? ''))
    expect(messages).toEqual(['1 人の紹介を止めました。'])
  })

  it('失敗の帯が出ている間に承認待ち一覧の再取得も失敗したとき、「もう一度読み込む」ボタンを隠さない', async () => {
    mocks.archiveAffiliate.mockRejectedValueOnce(new ApiError(403, 'この紹介者を止める権限がありません'))

    render(<AffiliatesV8 />)
    await flush()

    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog', { name: '1 人の紹介をまとめて止めますか？' })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })

    // 窓を閉じる際の承認待ち再取得を失敗させる
    state.failApprovals = true
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await flush()

    expect(document.body.textContent).toContain('田中紹介')
    expect(screen.getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  })

  it('承認待ち一覧が5,000件の上限で打ち切られたときは全件確認できないため、まとめて選択できない', async () => {
    mocks.approvalsList.mockImplementation(async () => ({
      success: true,
      data: Array.from({ length: 200 }, (_, idx) => ({
        eventId: `ev-${idx}`,
        affiliateId: 'af-999',
        affiliateName: '別の人',
        friendName: '友だち',
        lineAccountId: 'account-a',
        approvalStatus: 'pending' as const,
        createdAt: '2026-10-01T00:00:00Z',
      })),
    }))

    render(<AffiliatesV8 />)
    await flush()

    expect(document.body.textContent).toContain('承認待ちの成果が多いため一部のみ表示しています')
    expect((screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }) as HTMLInputElement).disabled).toBe(true)
  })

  it('店を切り替えた後に前の店の一覧や承認待ちの遅れた返事が届いても、今の店の表示を上書きしない', async () => {
    const shopAListResolvers: Array<(value: unknown) => void> = []
    const shopAApprovalResolvers: Array<(value: unknown) => void> = []
    mocks.affiliatesList.mockImplementation((accountId?: string) => {
      if (accountId === 'account-a') {
        return new Promise((resolve) => {
          shopAListResolvers.push(resolve)
        })
      }
      return Promise.resolve({
        success: true,
        data: [makeAffiliate(9, { name: '二号店の紹介者', code: 'shopb' })],
      })
    })
    mocks.approvalsList.mockImplementation(() => {
      if (state.accountId === 'account-a') {
        return new Promise((resolve) => {
          shopAApprovalResolvers.push(resolve)
        })
      }
      return Promise.resolve({ success: true, data: [] })
    })

    const view = render(<AffiliatesV8 />)
    await waitFor(() => expect(shopAListResolvers.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(shopAApprovalResolvers.length).toBeGreaterThanOrEqual(1))

    // 二号店へ切り替えて二号店の読み込みが完了する
    state.accountId = 'account-b'
    view.rerender(<AffiliatesV8 />)
    await flush()
    expect(screen.getByText('二号店の紹介者')).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: '二号店の紹介者を選ぶ' }) as HTMLInputElement).disabled).toBe(false)

    // 遅れて届いた本店の一覧と承認待ち（二号店の紹介者IDと同じIDを混ぜても無視される）
    await act(async () => {
      for (const resolve of shopAListResolvers) {
        resolve({
          success: true,
          data: [makeAffiliate(1, { name: '本店の古い紹介者', code: 'shopa' })],
        })
      }
      for (const resolve of shopAApprovalResolvers) {
        resolve({
          success: true,
          data: [
            {
              eventId: 'ev-stale',
              affiliateId: 'af-9',
              affiliateName: '二号店の紹介者',
              friendName: '友だち',
              lineAccountId: 'account-a',
              approvalStatus: 'pending',
              createdAt: '2026-10-01T00:00:00Z',
            },
          ],
        })
      }
    })
    await flush()

    expect(screen.getByText('二号店の紹介者')).toBeTruthy()
    expect(screen.queryByText('本店の古い紹介者')).toBeNull()
    expect((screen.getByRole('checkbox', { name: '二号店の紹介者を選ぶ' }) as HTMLInputElement).disabled).toBe(false)
  })

  it('承認待ち一覧の取得に失敗している間は0件とみなさず、まとめて紹介を止められない', async () => {
    state.failApprovals = true
    render(<AffiliatesV8 />)
    await flush()

    expect((screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }))
    expect(screen.queryByRole('region', { name: '選択中のまとめ操作' })).toBeNull()

    state.failApprovals = false
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    await flush()
    expect((screen.getByRole('checkbox', { name: '田中紹介を選ぶ' }) as HTMLInputElement).disabled).toBe(false)
  })

  it('閲覧のみの権限では選択枠や一括バーを出さない', async () => {
    state.manage = false
    verifiedStaffRole('staff')
    render(<AffiliatesV8 />)
    await flush()

    expect(screen.queryByRole('checkbox', { name: '田中紹介を選ぶ' })).toBeNull()
    expect(screen.queryByRole('region', { name: '選択中のまとめ操作' })).toBeNull()
  })
})

describe('前のまとめて停止で、止まったか確認できない人の知らせ', () => {
  const heldNote = /前の操作で止まったか確認できない紹介者 1 人：田中紹介（tanaka）/
  async function stop(name: string) {
    fireEvent.click(screen.getByRole('checkbox', { name: `${name}を選ぶ` }))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて紹介を止める' }))
    const dialog = await screen.findByRole('alertdialog')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' })) })
    await flush()
  }
  async function leaveTanakaUnknown() {
    mocks.archiveAffiliate.mockImplementation(async (id: string) => {
      if (id === 'af-1') throw new ApiError(503, 'Service Unavailable')
      state.affiliates = state.affiliates.map((item) => (item.id === id ? { ...item, isActive: false } : item))
      return { success: true }
    })
    const view = render(<AffiliatesV8 />)
    await flush()
    await stop('田中紹介')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '閉じる' }))
    await flush()
    return view
  }

  it('次のまとめて停止が成功しても残り、一覧で止まったと分かった時に消える', async () => {
    await leaveTanakaUnknown()
    expect(screen.queryByText(heldNote)).toBeNull()
    await stop('佐藤紹介')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText(heldNote)).toBeTruthy()

    state.affiliates = state.affiliates.map((item) => (item.id === 'af-1' ? { ...item, isActive: false } : item))
    fireEvent.click(screen.getByRole('button', { name: '一覧を読み直す' }))
    await flush()
    expect(screen.queryByText(heldNote)).toBeNull()
  })

  it('店を替えて戻っても、画面を開き直しても残り、［確かめました］で消える', async () => {
    const view = await leaveTanakaUnknown()
    state.accountId = 'account-b'
    view.rerender(<AffiliatesV8 />)
    await flush()
    expect(screen.queryByText(heldNote)).toBeNull()
    state.accountId = 'account-a'
    view.rerender(<AffiliatesV8 />)
    await flush()
    expect(screen.getByText(heldNote)).toBeTruthy()
    view.unmount()
    render(<AffiliatesV8 />)
    await flush()
    expect(screen.getByText(heldNote)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '確かめました' }))
    await flush()
    expect(screen.queryByText(heldNote)).toBeNull()
  })

  it('いまの結果の知らせも［確かめました］で消え、次の操作の後に出てこない', async () => {
    await leaveTanakaUnknown()
    fireEvent.click(screen.getByRole('button', { name: '確かめました' }))
    await flush()
    expect(document.body.textContent).not.toContain('止まったか確認できない')
    await stop('佐藤紹介')
    expect(screen.queryByText(heldNote)).toBeNull()
  })

  it('送っている間に店が替わった時も、元の店へ戻ると残っている', async () => {
    let fail!: (cause: unknown) => void
    mocks.archiveAffiliate.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject }))
    const view = render(<AffiliatesV8 />)
    await flush()
    await stop('田中紹介')
    state.accountId = 'account-b'
    view.rerender(<AffiliatesV8 />)
    await flush()
    await act(async () => { fail(new ApiError(503, 'Service Unavailable')) })
    await flush()
    expect(screen.queryByText(heldNote)).toBeNull()
    state.accountId = 'account-a'
    view.rerender(<AffiliatesV8 />)
    await flush()
    expect(screen.getByText(heldNote)).toBeTruthy()
  })
})
