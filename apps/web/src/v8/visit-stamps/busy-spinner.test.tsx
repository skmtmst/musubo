// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1' as string | null,
  role: 'owner' as string | null,
  cards: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  paperRequests: vi.fn(),
  reviewPaper: vi.fn(),
  wallet: vi.fn(),
  grant: vi.fn(),
  reverse: vi.fn(),
  setPin: vi.fn(),
  friendsList: vi.fn(),
  friendsGet: vi.fn(),
  staffList: vi.fn(),
  entries: vi.fn(),
  paperPhoto: vi.fn(),
  uploadImage: vi.fn(),
  replace: vi.fn(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-1', name: '銀座店' }] }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => fx.role,
  canManageRole: (r: string | null) => r === 'owner' || r === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('@/components/shared/toast', () => {
  const notifyToast = vi.fn()
  return { notifyToast, notifySaved: notifyToast }
})
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useRouter: () => ({ push: vi.fn(), replace: fx.replace, back: vi.fn() }),
    usePathname: () => '/visit-stamps',
    useSearchParams: () => {
      const search = useSyncExternalStore(
        listener => {
          window.addEventListener('popstate', listener)
          return () => window.removeEventListener('popstate', listener)
        },
        () => window.location.search,
      )
      return new URLSearchParams(search)
    },
  }
})
vi.mock('@/lib/visit-stamps-api', () => ({
  visitStampsApi: {
    notificationSettings: vi.fn(async () => ({ success: true, data: { version: 0, enabled: false, enabledAt: null, consumesMessages: 1, preview: { normal: '通常の見本', reward: '特典の見本' } } })),
    saveNotificationSettings: vi.fn(),
    storefrontQr: vi.fn(async () => ({ success: true, data: null })),
    cards: fx.cards,
    save: fx.save,
    create: fx.create,
    paperRequests: fx.paperRequests,
    reviewPaper: fx.reviewPaper,
    wallet: fx.wallet,
    grant: fx.grant,
    reverse: fx.reverse,
    setPin: fx.setPin,
    entries: fx.entries,
    paperPhoto: fx.paperPhoto,
  },
}))
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    friends: { list: fx.friendsList, get: fx.friendsGet },
    staff: { list: fx.staffList },
    uploads: { image: fx.uploadImage },
  },
  describeSaveFailure: (e: unknown) => (e instanceof Error ? e.message : '保存できませんでした。'),
}))

import { flushListUrlState } from '@/components/shared/list-url-state'
import VisitStampsV8 from './visit-stamps'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const card = {
  id: 'card-1',
  name: '然 来店スタンプカード',
  accountIds: ['acc-1'],
  active: true,
  version: 3,
  expectedVersion: 3,
  settings: {
    mode: 'visit' as const,
    amountUnit: 1000,
    maxPerVisit: 3,
    firstVisitBonus: 1,
    expiryMonths: 6,
    timezone: 'Asia/Tokyo',
    multipliers: [],
    rankMultipliers: [],
    rewards: [{ id: 'r1', name: 'ドリンク 1杯', stamps: 5 }],
  },
}

beforeEach(() => {
  fx.accountId = 'acc-1'
  flushListUrlState()
  window.history.replaceState(null, '', '/visit-stamps?tab=paper')
  fx.replace.mockImplementation((href: string) => {
    window.history.replaceState(null, '', href)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  fx.role = verifiedStaffRole('owner')
  fx.cards.mockResolvedValue({ success: true, data: [card] })
  fx.paperRequests.mockResolvedValue({
    success: true,
    data: [
      { id: 'p1', friend_id: 'f1', photo_url: '', stamps: 7, status: 'pending', created_at: '2026-01-12 11:14:00' },
      { id: 'p2', friend_id: 'f2', photo_url: '', stamps: 3, status: 'pending', created_at: '2026-01-12 12:00:00' },
    ],
  })
  fx.friendsList.mockResolvedValue({
    success: true,
    data: {
      items: [
        { id: 'f1', displayName: 'みさき', metadata: { name: '佐藤 みさき' } },
        { id: 'f2', displayName: 'けんじ', metadata: { name: '鈴木 けんじ' } },
      ],
    },
  })
  fx.friendsGet.mockImplementation(async (id: string) => ({ success: true, data: { id, displayName: id } }))
  fx.staffList.mockResolvedValue({ success: true, data: [] })
  fx.entries.mockResolvedValue({ success: true, data: { items: [], total: 0, page: 1, pageSize: 10 } })
  fx.paperPhoto.mockResolvedValue(new Blob(['x'], { type: 'image/jpeg' }))
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('来店スタンプのボタン処理中スピナーと連動防止', () => {
  it('紙のカード移行申請の行内「承認」は押した行だけスピナーが出て、他行は連動して回らず、二度押し防止と失敗復帰が働く', async () => {
    const hold = deferred<{ success: boolean; data: { id: string; status: string } }>()
    fx.reviewPaper.mockReturnValueOnce(hold.promise)

    render(<VisitStampsV8 />)
    const row1Approve = await screen.findByRole('button', { name: '佐藤 みさきさんの 7個を承認' })
    const row2Approve = await screen.findByRole('button', { name: '鈴木 けんじさんの 3個を承認' })
    const [row1Reject, row2Reject] = screen.getAllByRole('button', { name: '却下' })

    fireEvent.click(row1Approve)
    fireEvent.click(row1Approve)

    expect(fx.reviewPaper).toHaveBeenCalledTimes(1)
    expect(row1Approve.getAttribute('aria-busy')).toBe('true')
    expect(row1Approve.textContent).toContain('処理中…')
    // 承認中、同じ行の「却下」は押せない状態になるが、スピナーは回らない
    expect((row1Reject as HTMLButtonElement).disabled).toBe(true)
    expect(row1Reject.getAttribute('aria-busy')).toBeNull()
    expect(row1Reject.textContent).toBe('却下')
    // 2行目は押せない状態にはなるが、スピナーは連動して回らない
    expect((row2Approve as HTMLButtonElement).disabled).toBe(true)
    expect(row2Approve.getAttribute('aria-busy')).toBeNull()
    expect(row2Approve.textContent).toContain('承認')
    expect(row2Approve.textContent).not.toContain('処理中…')
    expect((row2Reject as HTMLButtonElement).disabled).toBe(true)
    expect(row2Reject.getAttribute('aria-busy')).toBeNull()

    await act(async () => {
      hold.reject(new Error('通信エラー'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(row1Approve.getAttribute('aria-busy')).toBeNull()
      expect((row1Approve as HTMLButtonElement).disabled).toBe(false)
      expect((row1Reject as HTMLButtonElement).disabled).toBe(false)
      expect(row1Approve.textContent).toContain('承認')
    })
  })

  it('紙のカード移行申請で「却下する」の通信中に同じ行の「承認」が連動して回らず、承認中も「却下」が回らない', async () => {
    const holdReject = deferred<{ success: boolean; data: { id: string; status: string } }>()
    fx.reviewPaper.mockReturnValueOnce(holdReject.promise)

    render(<VisitStampsV8 />)
    const row1Approve = await screen.findByRole('button', { name: '佐藤 みさきさんの 7個を承認' })
    const [row1Reject] = screen.getAllByRole('button', { name: '却下' })

    fireEvent.click(row1Reject)
    const dialog = await screen.findByRole('alertdialog', { name: '申請を却下する' })
    const reasonInput = within(dialog).getByLabelText(/理由/)
    fireEvent.change(reasonInput, { target: { value: '写真の数と合わないため' } })

    const confirmRejectBtn = within(dialog).getByRole('button', { name: '却下する' })
    fireEvent.click(confirmRejectBtn)
    fireEvent.click(confirmRejectBtn)

    expect(fx.reviewPaper).toHaveBeenCalledTimes(1)
    expect(fx.reviewPaper).toHaveBeenCalledWith('p1', 'reject', '写真の数と合わないため')
    // 押したダイアログの「却下する」だけがスピナー表示になる
    expect(confirmRejectBtn.getAttribute('aria-busy')).toBe('true')
    // 押していない同じ行の「承認」や行内の「却下」は連動して回らない
    expect((row1Approve as HTMLButtonElement).disabled).toBe(true)
    expect(row1Approve.getAttribute('aria-busy')).toBeNull()
    expect(row1Approve.textContent).toContain('承認')
    expect(row1Approve.textContent).not.toContain('処理中…')
    expect((row1Reject as HTMLButtonElement).disabled).toBe(true)
    expect(row1Reject.getAttribute('aria-busy')).toBeNull()

    await act(async () => {
      holdReject.reject(new Error('通信エラー'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(confirmRejectBtn.getAttribute('aria-busy')).toBeNull()
      expect((confirmRejectBtn as HTMLButtonElement).disabled).toBe(false)
      expect(row1Approve.getAttribute('aria-busy')).toBeNull()
      expect((row1Approve as HTMLButtonElement).disabled).toBe(false)
    })
  })
})
