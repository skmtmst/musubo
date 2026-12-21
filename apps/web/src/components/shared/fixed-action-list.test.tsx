// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import FixedActionList from './fixed-action-list'

const mocks = vi.hoisted(() => ({
  tagsList: vi.fn(),
  scenariosList: vi.fn(),
  friendsList: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
const stableRole = verifiedStaffRole('owner')
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/affiliates/new',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => stableRole,
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: mocks.tagsList },
      scenarios: { ...actual.api.scenarios, list: mocks.scenariosList },
      friends: { ...actual.api.friends, list: mocks.friendsList },
    },
  }
})

import AffiliateOfferCreateV8 from '@/v8/affiliate-offer-new/create'
import CreateAffiliateV8 from '@/v8/affiliates/create'

beforeEach(() => {
  mocks.tagsList.mockResolvedValue({ success: true, data: [{ id: 'tag-1', name: 'VIP' }] })
  mocks.scenariosList.mockResolvedValue({ success: true, data: [{ id: 'sc-1', name: '案内' }] })
  mocks.friendsList.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('FixedActionListとアフィリエイト作成画面の操作契約', () => {
  it('種類を選び対象を確定してから固定の保存口へ。取消は行を足さない', () => {
    const select = vi.fn()
    function Example() {
      const [enabled, setEnabled] = useState(false)
      return <FixedActionList options={[{ id: 'tag', label: 'タグを付ける', enabled, onEnabledChange: setEnabled, onSelect: select,
        picker: { title: 'タグを選ぶ', items: [{ id: 'tag-1', name: '紹介者' }] } }]} />
    }
    const { container } = render(<Example />)
    const open = () => { fireEvent.click(screen.getByRole('button', { name: '行うことを足す' })); fireEvent.click(screen.getByRole('menuitem', { name: 'タグを付ける' })) }
    open()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'キャンセル' }))
    expect(container.querySelectorAll('[data-action-row]')).toHaveLength(0)
    expect(select).not.toHaveBeenCalled()
    open()
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('radio', { name: /紹介者/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))
    expect(select).toHaveBeenCalledWith('tag-1')
    expect(container.querySelectorAll('[data-action-row]')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /並べ替える/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '行うことを足す' })).toBeNull()
  })

  it('固定の初期値は残し、確認して外した項目だけオフにする', () => {
    const saved = vi.fn()
    function Example() {
      const [on, setOn] = useState(true)
      return <FixedActionList options={[{ id: 'notify', label: '本人に知らせる', enabled: on, onEnabledChange: next => { setOn(next); saved(next) } }]} />
    }
    render(<Example />)
    expect(screen.getByRole('button', { name: '本人に知らせる' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /1つ目の行うこと.*操作/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
    expect(saved).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '削除する' }))
    expect(saved).toHaveBeenCalledWith(false)
  })

  it('案件作成とアフィリエイター作成はFixedActionListを描画し、成果地点への導線を置く', async () => {
    const offerView = render(<AffiliateOfferCreateV8 />)
    expect(await screen.findByRole('button', { name: '行うことを足す' })).toBeTruthy()
    expect(offerView.container.textContent).not.toContain('まだ選べません')
    expect(screen.getByRole('link', { name: '成果地点を見る' }).getAttribute('href')).toBe('/affiliates?tab=points')
    cleanup()

    render(<CreateAffiliateV8 />)
    expect(screen.getByRole('button', { name: /すぐに計測を始める|成果が出たら本人に知らせる/ })).toBeTruthy()
  })
})
