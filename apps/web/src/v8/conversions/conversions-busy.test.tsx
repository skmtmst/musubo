// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { rememberStaffIdentity } from '@/lib/staff-identity-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const state = vi.hoisted(() => ({
  account: 'a' as string | null,
  role: 'owner' as 'owner' | 'staff' | 'viewer',
  permissionKeys: null as string[] | null,
  tab: 'points',
  push: vi.fn(),
  definitions: vi.fn(),
  definitionReport: vi.fn(),
  definitionEvents: vi.fn(),
  ingestionEvents: vi.fn(),
  definitionDeleteImpact: vi.fn(),
  reviseDefinition: vi.fn(),
  appendReversal: vi.fn(),
  publishDefinition: vi.fn(),
  issueIngestSecret: vi.fn(),
  setIngestDisabled: vi.fn(),
  stopDefinition: vi.fn(),
  replaceDefinition: vi.fn(),
  deleteDefinition: vi.fn(),
  createDefinition: vi.fn(),
  exportDefinitions: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: state.push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(`tab=${state.tab}`),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: state.account,
    accounts: [
      { id: 'a', name: 'A店' },
      { id: 'b', name: 'B店' },
    ],
    loading: false,
  }),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return {
    ...actual,
    useStaffRole: () => {
      const currentRole = verifiedStaffRole(state.role)
      if (state.role === 'staff' && state.permissionKeys) {
        rememberStaffIdentity({
          id: 'staff-fixture',
          name: '本人',
          email: null,
          role: 'staff',
          lineLinked: false,
          twoFactorEnabled: false,
          isActive: true,
          permissionKeys: state.permissionKeys,
          notificationPreferences: {},
          inviteStatus: 'active',
          createdAt: '',
          updatedAt: '',
          assignedLineAccountId: null,
          canAccessDescendantAccounts: false,
        })
      }
      return currentRole
    },
  }
})

vi.mock('@/lib/use-narrow-viewport', () => ({
  useNarrowViewport: () => false,
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliates: { ...actual.api.affiliates, list: async () => ({ success: true, data: [] }) },
      affiliateOffers: { ...actual.api.affiliateOffers, list: async () => ({ success: true, data: [] }) },
      affiliateConversions: { ...actual.api.affiliateConversions, list: async () => ({ success: true, data: { items: [], total: 0 } }) },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [], unfiledCount: 0 }) },
      conversions: {
        ...actual.api.conversions,
        definitions: state.definitions,
        definitionReport: state.definitionReport,
        definitionEvents: state.definitionEvents,
        ingestionEvents: state.ingestionEvents,
        definitionDeleteImpact: state.definitionDeleteImpact,
        reviseDefinition: state.reviseDefinition,
        appendReversal: state.appendReversal,
        publishDefinition: state.publishDefinition,
        issueIngestSecret: state.issueIngestSecret,
        setIngestDisabled: state.setIngestDisabled,
        stopDefinition: state.stopDefinition,
        replaceDefinition: state.replaceDefinition,
        deleteDefinition: state.deleteDefinition,
        createDefinition: state.createDefinition,
        exportDefinitions: state.exportDefinitions,
      },
    },
  }
})

import AffiliatesV8 from '@/v8/affiliates/affiliates'
import ConversionListV8 from './list'

function deferred<T = unknown>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makePoint(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    sourceType: 'ec_order_confirmed',
    value: 12000,
    measureMethod: 'webhook',
    targetUrl: null,
    countRepeat: true,
    attributionDays: 90,
    sourceConfig: {},
    deduplicationMode: 'every',
    deduplicationWindowDays: null,
    valueMode: 'fixed',
    reversalPolicy: 'source_cancelled',
    lineAccountId: state.account ?? 'a',
    status: 'active',
    state: 'active',
    stateReason: null,
    ingest: { configured: true, disabledAt: null },
    version: 3,
    usageCount: 1,
    usageNames: ['ファネル 1'],
    metrics: {
      recordedCount: 10,
      netCount: 10,
      reversedCount: null,
      reversedValue: null,
      netValue: 120000,
      reversalState: 'unavailable',
      reversalReason: '',
      cancellationCount: null,
      cancellationValue: null,
    },
    stoppedAt: null,
    createdAt: '2026-01-10T00:00:00.000Z',
    updatedAt: '2026-08-25T09:00:00.000Z',
    ...overrides,
  }
}

function makeListResponse(items: unknown[]) {
  return {
    success: true,
    data: {
      items,
      stateCounts: { active: items.length, draft: 0, stopped: 0, invalid: 0, sourceStopped: 0, unused: 0 },
      range: {},
      pagination: { total: items.length, limit: 100, cursor: '0', nextCursor: null },
    },
  }
}

async function flush() {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  state.account = 'a'
  state.role = 'owner'
  state.permissionKeys = null
  state.tab = 'points'
  state.push.mockReset()
  state.definitions.mockReset().mockImplementation(async () => makeListResponse([
    makePoint('cp-1', '定期購入'),
    makePoint('cp-draft', '下書き地点', { status: 'draft', state: 'draft', valueMode: 'none', value: null }),
  ]))
  state.definitionReport.mockReset().mockResolvedValue({
    success: true,
    data: { kpis: { netCount: 10, previousNetCount: 8, netValue: 120000 }, byDefinition: [] },
  })
  state.definitionEvents.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [
        {
          id: 'ev-1',
          friendId: 'f-1',
          friendName: '佐藤',
          status: 'confirmed',
          approvalStatus: null,
          approvalRevision: 5,
          cancelled: false,
          reversed: false,
          latestReversalId: null,
          value: 12000,
          source: null,
          sourceEventId: null,
          createdAt: '2026-09-01T10:00:00.000Z',
        },
      ],
    },
  })
  state.ingestionEvents.mockReset().mockResolvedValue({ success: true, data: { items: [] } })
  state.definitionDeleteImpact.mockReset().mockImplementation(async (id: string) => ({
    success: true,
    data: {
      definition: { ...makePoint(id, '定期購入'), version: 3 },
      usages: [],
      eventCount: 10,
      canDelete: false,
      stopImpact: { affectedUsageCount: 1, preservesPastEvents: true, preservesUsages: true },
      replacementCandidates: [],
    },
  }))
  state.reviseDefinition.mockReset()
  state.appendReversal.mockReset()
  state.publishDefinition.mockReset()
  state.issueIngestSecret.mockReset()
  state.setIngestDisabled.mockReset()
  state.stopDefinition.mockReset()
  state.replaceDefinition.mockReset()
  state.deleteDefinition.mockReset()
  state.createDefinition.mockReset()
  state.exportDefinitions.mockReset()
})

afterEach(() => {
  cleanup()
  verifiedStaffRole(null)
  delete document.documentElement.dataset.theme
})

function EditHost() {
  return <ConversionListV8 accountId={state.account} editId="cp-1" />
}

const editSaveButton = () => screen.getByRole('button', { name: /^(この内容にする|保存中…)$/ })

it('実物の編集画面で保存中の回る印と送信引数を確認し、A→B→Aの作り直しでも完了まで二重送信しない', async () => {
  const pending = deferred()
  state.reviseDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-1' } })
  const locks = new Set<string>()
  const renderEdit = (account: string) => <ConversionListV8 key={account} accountId={account} editId="cp-1" {...({ pendingWrites: locks } as Record<string, unknown>)} />
  const view = render(renderEdit('a'))
  await flush()

  fireEvent.change(screen.getByLabelText('1件あたりの金額'), { target: { value: '15000' } })
  const button = editSaveButton()
  await act(async () => {
    fireEvent.click(button)
    fireEvent.click(button)
  })
  expect(screen.getByRole('button', { name: '保存中…' }).getAttribute('aria-busy')).toBe('true')
  expect(state.reviseDefinition).toHaveBeenCalledTimes(1)
  expect(state.reviseDefinition).toHaveBeenCalledWith('cp-1', {
    expectedVersion: 3,
    name: '定期購入',
    sourceType: 'ec_order_confirmed',
    sourceConfig: { exclusion: null, exclusionMemo: null },
    deduplicationMode: 'every',
    deduplicationWindowDays: null,
    valueMode: 'fixed',
    fixedValue: 15000,
    reversalPolicy: 'source_cancelled',
    attributionDays: 90,
    targetUrl: null,
    reason: '管理画面で成果地点を編集',
  })

  state.account = 'b'
  view.rerender(renderEdit('b'))
  await flush()
  state.account = 'a'
  view.rerender(renderEdit('a'))
  await flush()

  expect(screen.getByRole('button', { name: '保存中…' }).getAttribute('aria-busy')).toBe('true')
  expect(editSaveButton().hasAttribute('disabled')).toBe(true)
  await act(async () => {
    fireEvent.click(editSaveButton())
  })
  expect(state.reviseDefinition).toHaveBeenCalledTimes(1)

  await act(async () => {
    pending.resolve({ success: true, data: { id: 'cp-1' } })
  })
  await flush()
  expect(editSaveButton().hasAttribute('disabled')).toBe(false)
  await act(async () => {
    fireEvent.click(editSaveButton())
  })
  expect(state.reviseDefinition).toHaveBeenCalledTimes(2)
})

it('keyなしの店切替で編集の待ち表示を残さず、古い店の完了で新しい店の編集を閉じず読み直さない', async () => {
  const pending = deferred()
  state.reviseDefinition.mockReturnValueOnce(pending.promise)
  const view = render(<EditHost />)
  await flush()

  await act(async () => {
    fireEvent.click(editSaveButton())
  })
  expect(screen.getByRole('button', { name: '保存中…' }).getAttribute('aria-busy')).toBe('true')

  state.account = 'b'
  view.rerender(<EditHost />)
  await flush()

  expect(screen.getByRole('button', { name: 'この内容にする' }).hasAttribute('disabled')).toBe(false)
  const loadsBefore = state.definitions.mock.calls.length
  state.push.mockClear()

  await act(async () => {
    pending.resolve({ success: true, data: { id: 'cp-1' } })
  })
  await flush()

  expect(screen.getByRole('button', { name: 'この内容にする' })).toBeTruthy()
  expect(state.push).not.toHaveBeenCalled()
  expect(state.definitions).toHaveBeenCalledTimes(loadsBefore)
})

it.each(['response', 'throw'] as const)('編集が失敗(%s)してもボタンが押せる状態へ戻り、成功後もすぐ次の保存ができる', async (kind) => {
  const pending = deferred()
  state.reviseDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-1' } })
  render(<EditHost />)
  await flush()

  await act(async () => {
    fireEvent.click(editSaveButton())
  })
  await act(async () => {
    if (kind === 'throw') pending.reject(new Error('offline'))
    else pending.resolve({ success: false, error: '保存失敗' })
  })
  await flush()

  expect(editSaveButton().hasAttribute('disabled')).toBe(false)
  await act(async () => {
    fireEvent.click(editSaveButton())
  })
  await flush()
  expect(state.reviseDefinition).toHaveBeenCalledTimes(2)
})

it('詳細窓の鍵発行は押した後にくるくる表示になり、A→B→Aの作り直しを越えて完了まで二重送信しない', async () => {
  const pending = deferred()
  state.issueIngestSecret.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { secret: 'sec-2' } })
  const view = render(<AffiliatesV8 />)
  await flush()

  const openDetail = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '成果地点「定期購入」の操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
    await flush()
  }

  await openDetail()
  expect(within(screen.getByRole('table')).getByText('定期購入')).toBeTruthy()
  const issueButton = screen.getByRole('button', { name: '鍵を出し直す' })
  await act(async () => {
    fireEvent.click(issueButton)
    fireEvent.click(issueButton)
  })
  expect(screen.getByRole('button', { name: '発行しています…' }).getAttribute('aria-busy')).toBe('true')
  expect(state.issueIngestSecret).toHaveBeenCalledTimes(1)
  expect(state.issueIngestSecret).toHaveBeenCalledWith('cp-1', { expectedVersion: 3 })

  // タブとアカウントの往復で一覧を作り直す
  state.tab = 'affiliates'
  state.account = 'b'
  view.rerender(<AffiliatesV8 />)
  await flush()
  state.tab = 'points'
  state.account = 'a'
  view.rerender(<AffiliatesV8 />)
  await flush()

  await openDetail()
  const waitingButton = screen.getByRole('button', { name: '発行しています…' })
  expect(waitingButton.getAttribute('aria-busy')).toBe('true')
  expect(waitingButton.hasAttribute('disabled')).toBe(true)
  await act(async () => {
    fireEvent.click(waitingButton)
  })
  expect(state.issueIngestSecret).toHaveBeenCalledTimes(1)

  const loadsBefore = state.definitions.mock.calls.length
  await act(async () => {
    pending.resolve({ success: true, data: { secret: 'sec-1' } })
  })
  await flush()
  // 古いマウントの完了では読み直さず、現在の窓のロックが外れて押せる状態に戻る
  expect(state.definitions).toHaveBeenCalledTimes(loadsBefore)
  const readyButton = screen.getByRole('button', { name: '鍵を出し直す' })
  expect(readyButton.hasAttribute('disabled')).toBe(false)
  await act(async () => {
    fireEvent.click(readyButton)
  })
  expect(state.issueIngestSecret).toHaveBeenCalledTimes(2)
})

it('受け口切替と下書き公開も店の切替を越えてくるくる表示とロックを保ち、古い完了で新しい店の窓を閉じない', async () => {
  const togglePending = deferred()
  const publishPending = deferred()
  state.setIngestDisabled.mockReturnValueOnce(togglePending.promise).mockResolvedValue({
    success: true,
    data: { disabledAt: '2026-09-10T00:00:00.000Z', version: 4 },
  })
  state.publishDefinition.mockReturnValueOnce(publishPending.promise).mockResolvedValue({
    success: true,
    data: { id: 'cp-draft' },
  })

  const view = render(<AffiliatesV8 />)
  await flush()

  // 1. 受け口を止める
  fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
  await flush()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '受け口を止める' }))
  })
  expect(state.setIngestDisabled).toHaveBeenCalledTimes(1)
  expect(state.setIngestDisabled).toHaveBeenCalledWith('cp-1', { expectedVersion: 3, disabled: true })

  // タブ往復＋A→B→Aで詳細窓を開き直すと、通信中の受け口ボタンがくるくる表示になる
  state.tab = 'affiliates'
  state.account = 'b'
  view.rerender(<AffiliatesV8 />)
  await flush()
  state.tab = 'points'
  state.account = 'a'
  view.rerender(<AffiliatesV8 />)
  await flush()

  fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
  await flush()
  expect(screen.getByRole('button', { name: '止めています…' }).getAttribute('aria-busy')).toBe('true')
  await act(async () => {
    togglePending.resolve({ success: true, data: { disabledAt: '2026-09-10T00:00:00.000Z', version: 4 } })
  })
  await flush()
  fireEvent.click(within(screen.getByRole('dialog', { name: '定期購入' })).getByRole('button', { name: '閉じる' }))
  await flush()

  // 2. 下書きの公開中にkeyなしで店Bへ切り替えると、古い完了で店Bの窓を閉じず読み直さない
  fireEvent.click(screen.getByRole('button', { name: '成果地点「下書き地点」の操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
  await flush()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '計測をはじめる（公開）' }))
  })
  expect(screen.getByRole('button', { name: '公開しています' }).getAttribute('aria-busy')).toBe('true')
  expect(state.publishDefinition).toHaveBeenCalledWith('cp-draft', { expectedVersion: 3 })

  state.account = 'b'
  view.rerender(<AffiliatesV8 />)
  await flush()

  fireEvent.click(screen.getByRole('button', { name: '成果地点「下書き地点」の操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
  await flush()
  expect(screen.getByRole('button', { name: '計測をはじめる（公開）' }).hasAttribute('disabled')).toBe(false)

  const loadsBefore = state.definitions.mock.calls.length
  await act(async () => {
    publishPending.resolve({ success: true, data: { id: 'cp-draft' } })
  })
  await flush()
  expect(screen.getByRole('dialog', { name: '下書き地点' })).toBeTruthy()
  expect(state.definitions).toHaveBeenCalledTimes(loadsBefore)
})

it('止める窓もA→B→Aを越えてくるくる表示とロックを保ち、古い完了で閉じず、成功後の再開と失敗時の復帰ができる', async () => {
  const pending = deferred()
  state.stopDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-1' } })
  const view = render(<AffiliatesV8 />)
  await flush()

  const openStop = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '成果地点「定期購入」の操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '止める' }))
    await flush()
  }

  await openStop()
  fireEvent.change(screen.getByLabelText('止める理由'), { target: { value: '計測見直し' } })
  const confirm = () => screen.getByRole('button', { name: /^(止める|止めています)$/ })
  await act(async () => {
    fireEvent.click(confirm())
    fireEvent.click(confirm())
  })
  expect(screen.getByRole('button', { name: '止めています' }).getAttribute('aria-busy')).toBe('true')
  expect(state.stopDefinition).toHaveBeenCalledTimes(1)
  expect(state.stopDefinition).toHaveBeenCalledWith('cp-1', { expectedVersion: 3, reason: '計測見直し' })

  // A→B→A（タブ往復で作り直し）でも通信完了までボタンはくるくる表示で重ねて送らない
  state.tab = 'affiliates'
  state.account = 'b'
  view.rerender(<AffiliatesV8 />)
  await flush()
  state.tab = 'points'
  state.account = 'a'
  view.rerender(<AffiliatesV8 />)
  await flush()

  await openStop()
  expect(screen.getByRole('button', { name: '止めています' }).getAttribute('aria-busy')).toBe('true')
  expect(confirm().hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText('止める理由'), { target: { value: '計測見直し' } })
  await act(async () => {
    fireEvent.click(confirm())
  })
  expect(state.stopDefinition).toHaveBeenCalledTimes(1)

  const loadsBefore = state.definitions.mock.calls.length
  await act(async () => {
    pending.resolve({ success: true, data: { id: 'cp-1' } })
  })
  await flush()
  // 古い完了では現在の窓を閉じず一覧も読み直さないが、ロック解放で押せる状態へ戻る
  expect(screen.getByRole('dialog', { name: '「定期購入」を止めますか？' })).toBeTruthy()
  expect(state.definitions).toHaveBeenCalledTimes(loadsBefore)
  expect(confirm().hasAttribute('disabled')).toBe(false)

  // 失敗してもボタンが戻り、成功後にすぐ開き直して次の登録ができる
  state.stopDefinition.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ success: true, data: { id: 'cp-1' } })
  await act(async () => {
    fireEvent.click(confirm())
  })
  await flush()
  expect(confirm().hasAttribute('disabled')).toBe(false)

  await act(async () => {
    fireEvent.click(confirm())
  })
  await flush()
  expect(screen.queryByRole('dialog', { name: '「定期購入」を止めますか？' })).toBeNull()

  await openStop()
  fireEvent.change(screen.getByLabelText('止める理由'), { target: { value: '次の停止' } })
  expect(confirm().hasAttribute('disabled')).toBe(false)
})

it('成果の取消窓もくるくる表示とA→B→Aのロックを保ち、成功後の再開と失敗時の復帰ができる', async () => {
  const pending = deferred()
  state.appendReversal.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'rev-1', kind: 'reverse' } })
  const view = render(<AffiliatesV8 />)
  await flush()

  const openReversal = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '成果地点「定期購入」の操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
    await flush()
    const detail = screen.getByRole('dialog', { name: '定期購入' })
    fireEvent.click(within(detail).getByRole('button', { name: '取り消す' }))
    await flush()
  }

  await openReversal()
  const dialog = () => screen.getByRole('alertdialog', { name: 'この成果を取り消す' })
  fireEvent.change(within(dialog()).getByLabelText('理由'), { target: { value: '重複計上' } })
  const confirm = () => within(dialog()).getByRole('button', { name: /^(取り消す|処理中…)$/ })
  await act(async () => {
    fireEvent.click(confirm())
    fireEvent.click(confirm())
  })
  expect(within(dialog()).getByRole('button', { name: '処理中…' }).getAttribute('aria-busy')).toBe('true')
  expect(state.appendReversal).toHaveBeenCalledTimes(1)
  expect(state.appendReversal).toHaveBeenCalledWith('ev-1', {
    kind: 'reverse',
    reason: '重複計上',
    expectedReversalId: null,
    expectedApprovalStatus: null,
    expectedCancelled: false,
    expectedApprovalRevision: 5,
  })

  // A→B→Aで開き直しても通信完了まではくるくる表示で二重送信しない
  state.tab = 'affiliates'
  state.account = 'b'
  view.rerender(<AffiliatesV8 />)
  await flush()
  state.tab = 'points'
  state.account = 'a'
  view.rerender(<AffiliatesV8 />)
  await flush()

  await openReversal()
  expect(within(dialog()).getByRole('button', { name: '処理中…' }).getAttribute('aria-busy')).toBe('true')
  expect(confirm().hasAttribute('disabled')).toBe(true)
  await act(async () => {
    fireEvent.click(confirm())
  })
  expect(state.appendReversal).toHaveBeenCalledTimes(1)

  await act(async () => {
    pending.resolve({ success: true, data: { id: 'rev-1', kind: 'reverse' } })
  })
  await flush()
  expect(confirm().hasAttribute('disabled')).toBe(false)

  // 失敗時にボタンが戻り、成功後にすぐ開き直して次の取消ができる
  state.appendReversal.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ success: true, data: { id: 'rev-2', kind: 'reverse' } })
  fireEvent.change(within(dialog()).getByLabelText('理由'), { target: { value: '重複計上' } })
  await act(async () => {
    fireEvent.click(confirm())
  })
  await flush()
  expect(confirm().hasAttribute('disabled')).toBe(false)

  await act(async () => {
    fireEvent.click(confirm())
  })
  await flush()
  expect(screen.queryByRole('alertdialog', { name: 'この成果を取り消す' })).toBeNull()

  const detail = screen.getByRole('dialog', { name: '定期購入' })
  fireEvent.click(within(detail).getByRole('button', { name: '取り消す' }))
  await flush()
  expect(confirm().hasAttribute('disabled')).toBe(false)
})

it('複製とCSV書き出しも店の切替を越えてロックし、keyなしの店切替では待ち表示と通知帯を残さない', async () => {
  const duplicatePending = deferred()
  const exportPending = deferred<Blob>()
  state.createDefinition.mockReturnValueOnce(duplicatePending.promise).mockResolvedValue({ success: true, data: { id: 'cp-copy' } })
  state.exportDefinitions.mockReturnValueOnce(exportPending.promise).mockRejectedValueOnce(new Error('denied'))

  const view = render(<AffiliatesV8 />)
  await flush()

  // 複製とCSVを開始
  fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '複製する' }))
  fireEvent.click(screen.getByRole('button', { name: /CSVで書き出す/ }))
  await flush()

  expect(state.createDefinition).toHaveBeenCalledTimes(1)
  expect(state.createDefinition).toHaveBeenCalledWith({
    name: '「定期購入」のコピー',
    sourceType: 'ec_order_confirmed',
    sourceConfig: {},
    targetUrl: null,
    lineAccountId: 'a',
    deduplicationMode: 'every',
    deduplicationWindowDays: null,
    valueMode: 'fixed',
    fixedValue: 12000,
    reversalPolicy: 'source_cancelled',
    attributionDays: 90,
    usages: [],
  })
  expect(screen.getByRole('button', { name: '書き出しています…' }).getAttribute('aria-busy')).toBe('true')

  // keyなしで店Bへ切り替えると、CSVの待ち表示が残らず店Bでは操作できる
  state.account = 'b'
  view.rerender(<AffiliatesV8 />)
  await flush()
  const csvInB = screen.getByRole('button', { name: /CSVで書き出す/ })
  expect(csvInB.hasAttribute('disabled')).toBe(false)

  // 店BでCSV失敗帯を出した後、タブ往復で店Aへ戻ると店Bの失敗帯が消え、店Aの通信中ロックとくるくる表示が維持される
  await act(async () => {
    fireEvent.click(csvInB)
  })
  await flush()
  expect(screen.getByText('CSVを書き出せませんでした。権限を確認して、もう一度お試しください。')).toBeTruthy()

  state.account = 'a'
  view.rerender(<AffiliatesV8 />)
  await flush()
  expect(screen.queryByText('CSVを書き出せませんでした。権限を確認して、もう一度お試しください。')).toBeNull()
  expect(screen.getByRole('button', { name: '書き出しています…' }).getAttribute('aria-busy')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
  expect(screen.getByRole('menuitem', { name: /複製/ }).hasAttribute('disabled') || screen.getByRole('menuitem', { name: /複製/ }).getAttribute('aria-disabled') === 'true').toBe(true)

  // タブ往復（作り直し）しても完了までは複製を重ねない
  state.tab = 'affiliates'
  view.rerender(<AffiliatesV8 />)
  state.tab = 'points'
  view.rerender(<AffiliatesV8 />)
  await flush()
  fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
  expect(screen.getByRole('menuitem', { name: /複製/ }).hasAttribute('disabled') || screen.getByRole('menuitem', { name: /複製/ }).getAttribute('aria-disabled') === 'true').toBe(true)
  expect(state.createDefinition).toHaveBeenCalledTimes(1)

  await act(async () => {
    duplicatePending.resolve({ success: true, data: { id: 'cp-copy' } })
    exportPending.resolve(new Blob(['id\n']))
  })
  await flush()
})

it('StrictModeの下でも保存の成功と失敗後の再試行が正常に動く', async () => {
  state.reviseDefinition
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ success: true, data: { id: 'cp-1' } })
  render(<React.StrictMode><EditHost /></React.StrictMode>)
  await flush()

  await act(async () => {
    fireEvent.click(editSaveButton())
  })
  await flush()
  expect(editSaveButton().hasAttribute('disabled')).toBe(false)

  await act(async () => {
    fireEvent.click(editSaveButton())
  })
  await flush()
  expect(state.reviseDefinition).toHaveBeenCalledTimes(2)
  expect(state.push).toHaveBeenCalledWith('/affiliates?tab=points')
})

it.each([
  'edit',
  'issue',
  'toggle',
  'publish',
  'reversal',
  'stop',
  'replace',
  'delete',
  'duplicate',
  'csv',
] as const)('通信中に同じ店で権限があり→なし→ありと変わっても、完了までロックを保ち完了後に再操作できる(%s)', async (operation) => {
  const pending = deferred<unknown>()
  state.definitionDeleteImpact.mockImplementation(async (id: string) => ({
    success: true,
    data: {
      definition: { ...makePoint(id, '定期購入'), version: 3 },
      usages: [],
      eventCount: 0,
      canDelete: true,
      stopImpact: { affectedUsageCount: 0, preservesPastEvents: true, preservesUsages: true },
      replacementCandidates: [{ ...makePoint('cp-9', '後継地点'), version: 2 }],
    },
  }))

  const mockMap = {
    edit: () => state.reviseDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-1' } }),
    issue: () => state.issueIngestSecret.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { secret: 'sec-next' } }),
    toggle: () => state.setIngestDisabled.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { disabledAt: '2026-09-10T00:00:00.000Z', version: 4 } }),
    publish: () => state.publishDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-draft' } }),
    reversal: () => state.appendReversal.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'rev-next', kind: 'reverse' } }),
    stop: () => state.stopDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-1' } }),
    replace: () => state.replaceDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-1' } }),
    delete: () => state.deleteDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-1' } }),
    duplicate: () => state.createDefinition.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true, data: { id: 'cp-copy' } }),
    csv: () => state.exportDefinitions.mockReturnValueOnce(pending.promise).mockResolvedValue(new Blob(['id\n'])),
  }
  const spyMap = {
    edit: state.reviseDefinition,
    issue: state.issueIngestSecret,
    toggle: state.setIngestDisabled,
    publish: state.publishDefinition,
    reversal: state.appendReversal,
    stop: state.stopDefinition,
    replace: state.replaceDefinition,
    delete: state.deleteDefinition,
    duplicate: state.createDefinition,
    csv: state.exportDefinitions,
  }
  mockMap[operation]()
  const spy = spyMap[operation]

  const hostNode = () => (operation === 'edit' ? <EditHost /> : <AffiliatesV8 />)
  const view = render(hostNode())
  await flush()

  const openDetailFor = async (label: string) => {
    if (!screen.queryByRole('dialog', { name: label })) {
      fireEvent.click(screen.getByRole('button', { name: `成果地点「${label}」の操作` }))
      fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
      await flush()
    }
  }

  const openStopWithMode = async () => {
    if (!screen.queryByRole('dialog', { name: '「定期購入」を止めますか？' })) {
      fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '止める' }))
      await flush()
    }
    const stopDlg = screen.getByRole('dialog', { name: '「定期購入」を止めますか？' })
    if (operation === 'replace') {
      fireEvent.click(within(stopDlg).getByRole('radio', { name: /別の成果地点に差し替えてから止める/ }))
      fireEvent.click(screen.getByRole('button', { name: '差し替え先の成果地点' }))
      const picker = screen.getAllByRole('dialog').at(-1)!
      fireEvent.click(within(picker).getByRole('radio', { name: /後継地点/ }))
      fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
      await flush()
    } else if (operation === 'delete') {
      fireEvent.click(within(stopDlg).getByRole('radio', { name: /削除する/ }))
    }
    fireEvent.change(screen.getByLabelText('止める理由'), { target: { value: '権限変化の確認' } })
  }

  const trigger = async () => {
    if (operation === 'edit') {
      await act(async () => { fireEvent.click(editSaveButton()) })
    } else if (operation === 'issue') {
      await openDetailFor('定期購入')
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^(鍵を出し直す|発行しています…)$/ })) })
    } else if (operation === 'toggle') {
      await openDetailFor('定期購入')
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^(受け口を止める|受け口を再開する|止めています…|再開しています…)$/ })) })
    } else if (operation === 'publish') {
      await openDetailFor('下書き地点')
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^(計測をはじめる（公開）|公開しています)$/ })) })
    } else if (operation === 'reversal') {
      await openDetailFor('定期購入')
      if (!screen.queryByRole('alertdialog', { name: 'この成果を取り消す' })) {
        const detail = screen.getByRole('dialog', { name: '定期購入' })
        fireEvent.click(within(detail).getByRole('button', { name: '取り消す' }))
        await flush()
      }
      const dlg = screen.getByRole('alertdialog', { name: 'この成果を取り消す' })
      fireEvent.change(within(dlg).getByLabelText('理由'), { target: { value: '重複計上' } })
      await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: /^(取り消す|処理中…)$/ })) })
    } else if (operation === 'stop' || operation === 'replace' || operation === 'delete') {
      await openStopWithMode()
      const dlg = screen.getByRole('dialog', { name: '「定期購入」を止めますか？' })
      await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: /^(止める|削除する|止めています)$/ })) })
    } else if (operation === 'duplicate') {
      fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
      const item = screen.getByRole('menuitem', { name: /^(複製する|複製しています…)$/ })
      await act(async () => { fireEvent.click(item) })
    } else if (operation === 'csv') {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^(CSVで書き出す|書き出しています…)$/ })) })
    }
  }

  // 1. 通信を開始
  await trigger()
  expect(spy).toHaveBeenCalledTimes(1)

  // 2. 同じ店のまま権限が「あり → なし → あり」と変化
  state.role = 'viewer'
  view.rerender(hostNode())
  await flush()
  state.role = 'owner'
  view.rerender(hostNode())
  await flush()

  // 3. 通信完了までは Set のロックが効いており、二重送信されない
  if (operation === 'duplicate') {
    fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
    const dupItem = screen.getByRole('menuitem', { name: /複製/ })
    expect(dupItem.hasAttribute('disabled') || dupItem.getAttribute('aria-disabled') === 'true').toBe(true)
    fireEvent.click(dupItem)
  } else {
    await trigger()
  }
  expect(spy).toHaveBeenCalledTimes(1)

  // 4. 通信が完了したら待ち表示もロックも外れ、再操作で2回目を送信できる
  await act(async () => {
    pending.resolve(operation === 'csv' ? new Blob(['id\n']) : { success: true, data: { id: 'cp-1', secret: 'sec-1', disabledAt: null, version: 4 } })
  })
  await flush()

  if (operation === 'duplicate') {
    if (!screen.queryByRole('menuitem', { name: '複製する' })) {
      fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
    }
    fireEvent.click(screen.getByRole('menuitem', { name: '複製する' }))
    await flush()
  } else {
    await trigger()
    await flush()
  }
  expect(spy).toHaveBeenCalledTimes(2)
})

it('詳細窓を開いたまま編集権限を維持してCSV権限だけを往復させても、成果履歴・外部受信履歴と取消操作が戻る', async () => {
  state.ingestionEvents.mockResolvedValue({
    success: true,
    data: {
      items: [
        {
          id: 'ing-1',
          conversionPointId: 'cp-1',
          result: 'recorded',
          reason: null,
          isTest: false,
          sourceEventId: 'ev-src-1',
          friendId: 'f-1',
          payloadShape: null,
          signatureSha256: null,
          createdAt: '2026-09-02T10:00:00.000Z',
        },
      ],
    },
  })
  state.appendReversal.mockResolvedValue({ success: true, data: { id: 'rev-1', kind: 'reverse' } })

  const view = render(<AffiliatesV8 />)
  await flush()

  fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
  await flush()

  const detail = () => screen.getByRole('dialog', { name: '定期購入' })
  expect(within(detail()).getByText('佐藤')).toBeTruthy()
  expect(within(detail()).getByText('検知して数えた')).toBeTruthy()
  expect(within(detail()).getByRole('button', { name: '取り消す' })).toBeTruthy()

  // 編集権限（/conversions と conversion.definition.edit）は維持したまま、CSV権限（conversion.report.export）だけ「あり → なし → あり」と往復
  state.role = 'staff'
  state.permissionKeys = ['/conversions', 'conversion.definition.edit']
  view.rerender(<AffiliatesV8 />)
  await flush()

  state.role = 'owner'
  state.permissionKeys = null
  view.rerender(<AffiliatesV8 />)
  await flush()

  expect(within(detail()).getByText('佐藤')).toBeTruthy()
  expect(within(detail()).getByText('検知して数えた')).toBeTruthy()
  fireEvent.click(within(detail()).getByRole('button', { name: '取り消す' }))
  await flush()

  const reversalDialog = screen.getByRole('alertdialog', { name: 'この成果を取り消す' })
  fireEvent.change(within(reversalDialog).getByLabelText('理由'), { target: { value: 'CSV権限変化後の取消確認' } })
  await act(async () => {
    fireEvent.click(within(reversalDialog).getByRole('button', { name: '取り消す' }))
  })
  await flush()
  expect(state.appendReversal).toHaveBeenCalledTimes(1)
})

it('停止確認窓を開いたまま編集権限を維持してCSV権限だけを往復させても、影響表示を新世代で保ち停止できる', async () => {
  state.stopDefinition.mockResolvedValue({ success: true, data: { id: 'cp-1' } })
  const view = render(<AffiliatesV8 />)
  await flush()

  fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '止める' }))
  await flush()

  expect(screen.getByRole('dialog', { name: '「定期購入」を止めますか？' }).textContent).toContain('1か所で使われています。どうしますか。')

  // 編集権限はそのまま、CSV権限だけ「あり → なし → あり」と往復
  state.role = 'staff'
  state.permissionKeys = ['/conversions', 'conversion.definition.edit']
  view.rerender(<AffiliatesV8 />)
  await flush()

  state.role = 'owner'
  state.permissionKeys = null
  view.rerender(<AffiliatesV8 />)
  await flush()

  const stopDlg = screen.getByRole('dialog', { name: '「定期購入」を止めますか？' })
  expect(stopDlg.textContent).toContain('1か所で使われています。どうしますか。')
  fireEvent.change(within(stopDlg).getByLabelText('止める理由'), { target: { value: 'CSV権限変化後の停止確認' } })
  await act(async () => {
    fireEvent.click(within(stopDlg).getByRole('button', { name: '止める' }))
  })
  await flush()
  expect(state.stopDefinition).toHaveBeenCalledTimes(1)
})

it('取消確認窓や編集画面を開いたまま編集権限を維持してCSV権限だけを往復させても、入力を保ったまま送信できる', async () => {
  state.appendReversal.mockResolvedValue({ success: true, data: { id: 'rev-2', kind: 'reverse' } })
  state.reviseDefinition.mockResolvedValue({ success: true, data: { id: 'cp-1' } })

  // 1. 取消確認窓を開いて理由を入れた状態で CSV 権限だけ往復
  const listView = render(<AffiliatesV8 />)
  await flush()
  fireEvent.click(screen.getByRole('button', { name: '成果地点「定期購入」の操作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '成果地点の詳細を見る' }))
  await flush()
  fireEvent.click(within(screen.getByRole('dialog', { name: '定期購入' })).getByRole('button', { name: '取り消す' }))
  await flush()

  const reversalDlg = screen.getByRole('alertdialog', { name: 'この成果を取り消す' })
  fireEvent.change(within(reversalDlg).getByLabelText('理由'), { target: { value: '入力途中の取消理由' } })

  state.role = 'staff'
  state.permissionKeys = ['/conversions', 'conversion.definition.edit']
  listView.rerender(<AffiliatesV8 />)
  await flush()
  state.role = 'owner'
  state.permissionKeys = null
  listView.rerender(<AffiliatesV8 />)
  await flush()

  const keptReversalDlg = screen.getByRole('alertdialog', { name: 'この成果を取り消す' })
  expect((within(keptReversalDlg).getByLabelText('理由') as HTMLInputElement).value).toBe('入力途中の取消理由')
  await act(async () => {
    fireEvent.click(within(keptReversalDlg).getByRole('button', { name: '取り消す' }))
  })
  await flush()
  expect(state.appendReversal).toHaveBeenCalledTimes(1)
  listView.unmount()

  // 2. 編集画面（editId指定）を開いて金額を変えた状態で CSV 権限だけ往復しても入力が消えず保存できる
  const editView = render(<EditHost />)
  await flush()
  fireEvent.change(screen.getByLabelText('1件あたりの金額'), { target: { value: '18000' } })

  state.role = 'staff'
  state.permissionKeys = ['/conversions', 'conversion.definition.edit']
  editView.rerender(<EditHost />)
  await flush()
  state.role = 'owner'
  state.permissionKeys = null
  editView.rerender(<EditHost />)
  await flush()

  expect((screen.getByLabelText('1件あたりの金額') as HTMLInputElement).value).toBe('18000')
  await act(async () => {
    fireEvent.click(editSaveButton())
  })
  await flush()
  expect(state.reviseDefinition).toHaveBeenCalledTimes(1)
  expect(state.reviseDefinition).toHaveBeenCalledWith('cp-1', expect.objectContaining({ fixedValue: 18000 }))
  editView.unmount()
  await flush()
})

