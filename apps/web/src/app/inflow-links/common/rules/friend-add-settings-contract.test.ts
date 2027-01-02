// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  params: new URLSearchParams(''),
  list: vi.fn(),
  get: vi.fn(),
  saveDraft: vi.fn(),
  createDraft: vi.fn(),
  test: vi.fn(),
  validate: vi.fn(),
  publish: vi.fn(),
  conflicts: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
  account: {
    selectedAccountId: 'account-a',
    selectedAccount: { id: 'account-a', name: '本店' },
    accounts: [{ id: 'account-a', name: '本店' }, { id: 'account-b', name: '支店' }, { id: 'account-c', name: '別館' }],
    loading: false,
  },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  useSearchParams: () => fx.params,
  usePathname: () => '/inflow-links/common/rules',
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [{ id: 't1', name: 'VIP' }] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      templates: { ...actual.api.templates, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      entryRoutes: { ...actual.api.entryRoutes, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      friendAddRules: {
        ...actual.api.friendAddRules,
        list: fx.list,
        get: fx.get,
        saveDraft: fx.saveDraft,
        createDraft: fx.createDraft,
        test: fx.test,
        validate: fx.validate,
        publish: fx.publish,
        conflicts: fx.conflicts,
      },
    },
  }
})

import FriendAddSettingsPage from './page'

function makeRuleDetail(accountId: string, id: string, name: string, status: 'draft' | 'published' = 'draft') {
  return {
    rule: {
      id, accountId, friendKind: 'first_time' as const, name,
      folderName: '店頭', priority: 1, isFallback: false, status,
      versionId: 'v1', versionNumber: 1, versionStatus: status, version: 1,
      lastTestStatus: null, lastTestedAt: null, lastTestedByStaffId: null, lastTestedByStaffName: null,
      publishedAt: null, matchedLast7Days: 0, routeNames: ['店頭QR'], scenarioName: '初回シナリオ',
      definition: {
        routeIds: ['route-1'], scenarioId: 'sc-1', messageType: 'text' as const, messageText: 'ようこそ',
        timing: 'immediate' as const, actions: [], friendCondition: '', activeFrom: null, activeUntil: null,
      },
    },
    options: {
      routes: [{ id: 'route-1', name: '店頭QR', code: 'shop-qr' }],
      scenarios: [{ id: 'sc-1', name: '初回シナリオ' }],
      tags: [{ id: 't1', name: 'VIP' }],
      folders: [{ id: 'f1', name: '店頭', color: 'blue' }],
    },
    staffNotification: { status: 'connected' },
  }
}

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.params = new URLSearchParams('')
  fx.account = {
    selectedAccountId: 'account-a',
    selectedAccount: { id: 'account-a', name: '本店' },
    accounts: [{ id: 'account-a', name: '本店' }, { id: 'account-b', name: '支店' }, { id: 'account-c', name: '別館' }],
    loading: false,
  }
  fx.get.mockReset()
  fx.saveDraft.mockReset().mockResolvedValue({ success: true, data: { id: 'rule-shop', version: 2 } })
  fx.createDraft.mockReset().mockResolvedValue({ success: true, data: { id: 'rule-shop', version: 1 } })
  fx.test.mockReset().mockResolvedValue({ success: true, data: { matched: true, reasons: [], stateChanged: false } })
  fx.validate.mockReset().mockResolvedValue({ success: true, data: { checks: [{ key: 'routes', status: 'passed', detail: 'ok' }] } })
  fx.publish.mockReset().mockResolvedValue({ success: true, data: { id: 'rule-shop' } })
  fx.conflicts.mockReset().mockResolvedValue({ success: true, data: { rules: [], conflicts: [] } })
  fx.list.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'rule-shop', accountId: 'account-a', friendKind: 'first_time', name: '店頭QRの初回案内',
        folderName: '店頭', priority: 1, isFallback: false, status: 'published',
        versionId: 'v1', versionNumber: 1, versionStatus: 'published', version: 1,
        lastTestStatus: 'succeeded', lastTestedAt: null, lastTestedByStaffId: null, lastTestedByStaffName: null,
        publishedAt: '2026-12-01T00:00:00Z', matchedLast7Days: 5, routeNames: ['店頭QR'], scenarioName: null,
        definition: {
          routeIds: ['route-1'], scenarioId: null, messageType: 'text', messageText: 'ようこそ',
          timing: 'immediate', actions: [], friendCondition: '', activeFrom: null, activeUntil: null,
        },
      }],
      total: 1,
      nextCursor: null,
      folderCounts: [{ name: '店頭', count: 1 }],
      summary: { rules: 1, active: 1, recentAdds: 5, captured: 5, unknownRoute: 0, delivered: 5, failed: 0 },
      options: { routes: [], scenarios: [], tags: [{ id: 't1', name: 'VIP' }], folders: [{ name: '店頭', color: 'blue' }] },
    },
  })
})

afterEach(cleanup)

describe('友だち追加URLの決まりの一覧と新規作成の画面配線', () => {
  it('一覧はAPIから取得し、新規作成（?view=new）と編集リンクを描画する', async () => {
    const { container } = render(React.createElement(FriendAddSettingsPage))
    await screen.findByText('店頭QRの初回案内')
    expect(fx.list).toHaveBeenCalled()
    expect(container.querySelector('a[href="/inflow-links/common/rules?view=new"]')).not.toBeNull()
    expect(container.querySelector('a[href*="rule-shop"]')).not.toBeNull()
    expect(container.textContent).not.toContain('準備中')
  })

  it('view=new では作成画面を描画し、タグ付与など実接続済みの操作を提供する', async () => {
    fx.params = new URLSearchParams('view=new&step=actions')
    const { container } = render(React.createElement(FriendAddSettingsPage))
    const card = await screen.findByRole('region', { name: 'あわせて行うこと' })
    const addBtn = card.querySelector('button') as HTMLButtonElement
    fireEvent.click(addBtn)
    await screen.findByText('タグを付ける')
    expect(container.textContent).not.toContain('準備中')
  })

  it('編集画面でアカウントを切り替えた後、旧アカウントの遅い応答で表示を上書きせず別アカウントへ保存できない', async () => {
    let resolveStaleA!: (value: unknown) => void
    let resolveFailC!: (value: unknown) => void
    fx.get.mockImplementation((accountId: string, id: string) => {
      if (accountId === 'account-a') return new Promise((resolve) => { resolveStaleA = resolve })
      if (accountId === 'account-b') return Promise.resolve({ success: true, data: makeRuleDetail('account-b', id, 'B店の設定') })
      return new Promise((resolve) => { resolveFailC = resolve })
    })
    fx.params = new URLSearchParams('view=edit&id=rule-shop&step=basic')
    const view = render(React.createElement(FriendAddSettingsPage))
    await waitFor(() => expect(fx.get).toHaveBeenCalledWith('account-a', 'rule-shop'))

    // account-a の取得が返る前に account-b へ切り替え、account-b の設定を表示する
    fx.account = { ...fx.account, selectedAccountId: 'account-b', selectedAccount: { id: 'account-b', name: '支店' } }
    view.rerender(React.createElement(FriendAddSettingsPage))
    expect(await screen.findByDisplayValue('B店の設定')).toBeTruthy()

    // 遅れて届いた account-a の応答が B店の表示を上書きしない
    await act(async () => {
      resolveStaleA({ success: true, data: makeRuleDetail('account-a', 'rule-shop', 'A店の古い設定') })
    })
    expect(screen.getByDisplayValue('B店の設定')).toBeTruthy()
    expect(screen.queryByDisplayValue('A店の古い設定')).toBeNull()

    // 表示中の account-b とは一致しているため、下書き保存は account-b 宛てに saveDraft を呼ぶ
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    await waitFor(() => expect(fx.saveDraft).toHaveBeenCalledTimes(1))
    expect(fx.saveDraft).toHaveBeenCalledWith(
      'rule-shop',
      expect.objectContaining({ accountId: 'account-b', name: 'B店の設定' }),
      expect.any(String),
    )

    // account-c へ切り替えた直後の読み込み中は、B店の設定を残して保存できない
    fx.account = { ...fx.account, selectedAccountId: 'account-c', selectedAccount: { id: 'account-c', name: '別館' } }
    view.rerender(React.createElement(FriendAddSettingsPage))
    expect(await screen.findByLabelText('設定を読み込んでいます')).toBeTruthy()
    expect(screen.queryByDisplayValue('B店の設定')).toBeNull()
    expect(screen.queryByRole('button', { name: '下書きを保存' })).toBeNull()
    expect(fx.saveDraft).toHaveBeenCalledTimes(1)
    expect(fx.createDraft).not.toHaveBeenCalled()

    // account-c の読み込みが失敗した後も、B店の設定を残して別アカウントへ保存できない
    await act(async () => {
      resolveFailC({ success: false, error: '対象の設定が見つかりません' })
    })
    expect(await screen.findByText('対象の設定が見つかりません')).toBeTruthy()
    expect(screen.queryByDisplayValue('B店の設定')).toBeNull()
    const staleSaveButton = screen.queryByRole('button', { name: '下書きを保存' })
    if (staleSaveButton) fireEvent.click(staleSaveButton)
    expect(staleSaveButton).toBeNull()
    expect(fx.saveDraft).toHaveBeenCalledTimes(1)
    expect(fx.createDraft).not.toHaveBeenCalled()
  })

  it('テスト実行後に設定を変更すると、古いテスト結果を現在の設定の判定として扱わない', async () => {
    fx.get.mockResolvedValue({ success: true, data: makeRuleDetail('account-a', 'rule-shop', '店頭QRの初回案内', 'draft') })
    fx.params = new URLSearchParams('view=edit&id=rule-shop&step=preview')
    const view = render(React.createElement(FriendAddSettingsPage))

    const testButton = await screen.findByRole('button', { name: 'テストする（送らずに判定）' })
    const enableButton = () => screen.getByRole('button', { name: '有効にする' }) as HTMLButtonElement
    fireEvent.click(enableButton())
    expect((await screen.findByRole('alert')).textContent).toContain('まだ有効にできません。テストで判定がまだ通っていません。')
    expect(fx.publish).not.toHaveBeenCalled()

    // テストを実行すると現在の設定に対する判定が通る
    fireEvent.click(testButton)
    expect(await screen.findByText('テストで判定が通りました。')).toBeTruthy()

    // 基本設定へ移って名前を変更し、保存・再テストせず確認段へ戻る
    fx.params = new URLSearchParams('view=edit&id=rule-shop&step=basic')
    view.rerender(React.createElement(FriendAddSettingsPage))
    const nameInput = await screen.findByDisplayValue('店頭QRの初回案内')
    fireEvent.change(nameInput, { target: { value: '変更後の初回案内' } })

    fx.params = new URLSearchParams('view=edit&id=rule-shop&step=preview')
    view.rerender(React.createElement(FriendAddSettingsPage))

    // 変更後の設定では古いテスト結果が無効になり、有効化できない
    expect(await screen.findByText('まだテストしていません')).toBeTruthy()
    expect(screen.queryByText('テストで判定が通りました。')).toBeNull()
    fireEvent.click(enableButton())
    expect((await screen.findByRole('alert')).textContent).toContain('テストで判定がまだ通っていません。')
    expect(fx.publish).not.toHaveBeenCalled()
  })
})
