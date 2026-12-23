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
    expect(dialog.textContent).toContain('あとから再開できます')

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'まとめて止める' }))
    })
    expect(mocks.archiveAffiliate.mock.calls.map((call) => call[0])).toEqual(['af-1', 'af-2'])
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

  it('通信失敗・時間切れ・5xxでは残りの紹介者へ送らずに止め、結果を確認できない名前と番号を分けて4分類で出し一覧の再読込を案内する', async () => {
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
    expect(alertText).toContain('失敗 1 人')
    expect(alertText).toContain('結果を確認できない 1 人')
    expect(alertText).toContain('していない 1 人')
    expect(alertText).toContain('鈴木紹介（suzuki）')
    expect(alertText).toContain('高橋紹介')
    expect(alertText).toContain('一覧を読み直')
    expect(alertText).not.toContain('できませんでした')
    expect(alertText).not.toContain('もう一度押すと')
    expect(within(currentDialog).getByRole('button', { name: 'もう一度' }).hasAttribute('disabled')).toBe(true)

    expect(currentDialog.textContent).toContain('結果を確認できない紹介者（1 人）')
    expect(currentDialog.textContent).toContain('止められなかった紹介者（1 人）')
    expect(currentDialog.textContent).toContain('していない紹介者（1 人）')

    // 閉じた後も一覧の帯に4分類と対象が残り、再読込を案内する
    fireEvent.click(within(currentDialog).getByRole('button', { name: 'キャンセル' }))
    await flush()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.body.textContent).toContain('済み 1 人')
    expect(document.body.textContent).toContain('失敗 1 人')
    expect(document.body.textContent).toContain('結果を確認できない 1 人')
    expect(document.body.textContent).toContain('していない 1 人')
    expect(document.body.textContent).toContain('鈴木紹介（suzuki）')
    expect(document.body.textContent).toContain('佐藤紹介')
    expect(document.body.textContent).toContain('高橋紹介')
    expect(document.body.textContent).not.toContain('もう一度押すと')
    expect(screen.queryAllByRole('checkbox', { checked: true })).toHaveLength(0)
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
    expect(toastText).toContain('済み 1 人')
    expect(toastText).toContain('失敗 0 人')
    expect(toastText).toContain('結果を確認できない 0 人')
    expect(toastText).toContain('していない 1 人')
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
