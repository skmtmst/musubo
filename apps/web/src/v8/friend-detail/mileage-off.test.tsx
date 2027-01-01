// @vitest-environment happy-dom
/*
 * マイルを使っていない店の友だち詳細。読み込みの失敗と見せず、マイルの欄・タブ・入口を出さない。
 * 本当の失敗（mileageStatus='error'）は今までどおり「読み込めませんでした」と読み直しを出す。
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ tab: 'timeline', mileageStatus: 'disabled' as 'idle' | 'loading' | 'ready' | 'error' | 'disabled', loadMileage: vi.fn(), push: vi.fn() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(`id=f-1&tab=${fx.tab}`),
  useRouter: () => ({ push: fx.push, replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/friends/detail',
}))
vi.mock('@/components/shared/list-navigation', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/shared/list-navigation')>(),
  useListNavigationRouter: () => ({ push: fx.push, replace: vi.fn() }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' } }),
}))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }) }))
vi.mock('@/lib/api/helpers/gap3', () => ({ memberRanksApi: { friend: vi.fn(async () => ({ success: true, data: { current: null, history: [] } })), program: vi.fn(async () => ({ success: true, data: { tiers: [] } })) } }))
vi.mock('./miles-statement', () => ({ default: () => <div>見本のマイル明細</div> }))
vi.mock('./use-friend-store', () => ({ useFriendStore: () => ({ state: { status: 'ready', lineAccountId: 'acc-1', displayName: '本店' }, reload: vi.fn() }) }))
vi.mock('./use-friend-detail', () => ({
  useFriendDetail: () => ({
    loading: false, loadForbidden: false, friendMissing: false, error: '', setError: vi.fn(), loadFriend: vi.fn(),
    upcoming: null, upcomingStatus: 'ready', loadUpcoming: vi.fn(),
    fields: [], hiddenPersonalCount: 0, values: {}, setValues: vi.fn(), fieldsStatus: 'ready', loadFields: vi.fn(), fieldFolders: [], fieldFoldersStatus: 'ready',
    saving: false, saveError: '', saveNotice: '', warnings: [], saveFields: vi.fn(),
    mileage: fx.mileageStatus === 'ready' ? { programId: 'p', programName: 'p', available: 12, pending: 0, lifetimeEarned: 12, spent: 0 } : null,
    mileageInsights: fx.mileageStatus === 'ready' ? { accountCount: 1 } : null, mileageConnections: [],
    mileageStatus: fx.mileageStatus, loadMileage: fx.loadMileage,
    richMenu: null, richMenuStatus: 'ready', loadRichMenu: vi.fn(),
    historyItems: [], historyStatus: 'ready', historyNextCursor: null, historyLoadingMore: false, historyMoreError: false, loadHistory: vi.fn(),
    submissions: [], submissionsStatus: 'idle', submissionsTotal: null, submissionsNextCursor: null, submissionsLoadingMore: false, submissionsMoreError: false, loadSubmissions: vi.fn(),
    friend: { id: 'f-1', lineAccountId: 'acc-1', displayName: '見本 友だち', pictureUrl: null, createdAt: '2026-10-01T00:00:00.000Z', support: null, tags: [], memo: '' },
  }),
}))
vi.mock('./permissions', () => ({ useFriendDetailPermissions: () => ({ manage: true, editSupport: true, saveFields: true, canEditField: () => true, viewOnly: false }) }))
vi.mock('./dialogs', () => ({ useScenarioPicker: () => ({ openPicker: vi.fn(), dialog: null }), useSupportEditor: () => ({ openEditor: vi.fn(), dialog: null }) }))
vi.mock('@/lib/use-customer-deletion', () => ({ useCustomerDeletion: () => ({ target: null, busy: false, blocked: false, error: null, open: vi.fn(), close: vi.fn(), confirm: vi.fn() }) }))

import FriendDetailV8 from './detail'

const tabNames = () => within(screen.getByRole('tablist', { name: '友だち詳細の中身' })).queryAllByRole('tab').map(tab => tab.textContent)

beforeEach(() => { fx.tab = 'timeline'; fx.mileageStatus = 'disabled'; fx.loadMileage.mockReset(); fx.push.mockReset() })
afterEach(cleanup)

describe('マイルを使っていない店', () => {
  it('概要では読み込みの失敗を出さず「マイルは使っていません」と案内し、読み直し・詳細への入口を出さない', () => {
    render(<FriendDetailV8 />)
    expect(screen.getByText('マイルは使っていません')).toBeTruthy()
    expect(screen.queryByText('マイルを読み込めませんでした')).toBeNull()
    expect(screen.queryByText(/つながり情報を読み込めませんでした/)).toBeNull()
    expect(screen.getByText('マイルを使っていないため、つながり情報は表示しません。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'もう一度読み込む' })).toBeNull()
    expect(document.querySelector('a[href^="/mileage"]')).toBeNull()
    expect(fx.loadMileage).not.toHaveBeenCalled()
  })

  it('タブの列からマイルを外し、「…」にもマイルの入口を出さない', () => {
    render(<FriendDetailV8 />)
    expect(tabNames()).not.toContain('マイル')
    expect(tabNames()).toContain('回答フォーム')
    fireEvent.click(screen.getByRole('button', { name: 'その他の操作' }))
    expect(screen.queryByRole('menuitem', { name: /マイルを確認/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /重複候補を確認/ })).toBeTruthy()
  })

  it('マイルのタブを直接開いたときは、機能がオフの共通の案内を出す', () => {
    fx.tab = 'miles'
    render(<FriendDetailV8 />)
    expect(screen.getByText('この機能は設定でオフになっています')).toBeTruthy()
    expect(document.querySelector('[data-feature-disabled="mileage"]')).toBeTruthy()
    expect(screen.queryByText('見本のマイル明細')).toBeNull()
  })
})

describe('マイルの取得に失敗した店（本当の失敗）', () => {
  it('概要に失敗と読み直しを出し、押すと読み直す', () => {
    fx.mileageStatus = 'error'
    render(<FriendDetailV8 />)
    expect(screen.getByText('マイルを読み込めませんでした')).toBeTruthy()
    expect(screen.getByText(/つながり情報を読み込めませんでした/)).toBeTruthy()
    expect(screen.queryByText('マイルは使っていません')).toBeNull()
    const retries = screen.getAllByRole('button', { name: 'もう一度読み込む' })
    fireEvent.click(retries[0]!)
    expect(fx.loadMileage).toHaveBeenCalledTimes(1)
    expect(document.querySelector('a[href^="/mileage/friends/detail"]')).toBeTruthy()
  })

  it('タブの列と「…」のマイルの入口は残す', () => {
    fx.mileageStatus = 'error'
    render(<FriendDetailV8 />)
    expect(tabNames()).toContain('マイル')
    fireEvent.click(screen.getByRole('button', { name: 'その他の操作' }))
    expect(screen.getByRole('menuitem', { name: /マイルを確認/ })).toBeTruthy()
  })

  it.each(['idle', 'loading', 'error', 'ready'] as const)('取得の状態が %s のときは、マイルのタブを機能オフの案内にしない', (status) => {
    fx.mileageStatus = status
    fx.tab = 'miles'
    render(<FriendDetailV8 />)
    expect(screen.queryByText('この機能は設定でオフになっています')).toBeNull()
    expect(screen.getByText('見本のマイル明細')).toBeTruthy()
  })
})
