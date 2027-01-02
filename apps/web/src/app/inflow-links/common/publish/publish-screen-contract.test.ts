// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  query: 'id=rule-a',
  get: vi.fn(),
  validate: vi.fn(),
  conflicts: vi.fn(),
  publish: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  account: { selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '本店' }] },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => fx.router,
  useSearchParams: () => new URLSearchParams(fx.query),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: vi.fn(),
  usePageCrumbs: vi.fn(),
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
  loadStaffIdentity: async () => ({ success: true, data: { name: '担当者' } }),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: {
        ...actual.api.staff,
        me: vi.fn().mockResolvedValue({ success: true, data: { id: 'self', role: 'owner', name: '担当者' } }),
      },
      friendAddRules: {
        ...actual.api.friendAddRules,
        get: fx.get,
        validate: fx.validate,
        conflicts: fx.conflicts,
        publish: fx.publish,
      },
    },
  }
})

import FriendAddPublishV8 from '@/v8/friend-add-publish/publish'

const rule = {
  id: 'rule-a', versionId: 'version-a', name: '初回の案内', status: 'draft', friendKind: 'new', priority: 2,
  routeNames: ['店頭'], isFallback: false, lastTestStatus: 'succeeded', lastTestedAt: '2026-11-28T10:30:00',
  definition: { routeIds: ['route-a'], messageType: 'text', messageText: 'ご登録ありがとうございます', timing: 'immediate', actions: [], scenarioId: null, resendSuppressionHours: 24 },
}

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.query = 'id=rule-a'
  fx.get.mockReset().mockResolvedValue({
    success: true,
    data: { rule, options: { routes: [], scenarios: [], tags: [] }, staffNotification: { status: 'connected', reason: null } },
  })
  fx.validate.mockReset().mockResolvedValue({
    success: true,
    data: {
      canPublish: false,
      estimatedAudienceCount: 999,
      checks: [{ key: 'message', status: 'failed', label: '本文の確認', detail: '本文が1文字以上必要です' }],
    },
  })
  fx.conflicts.mockReset().mockResolvedValue({ success: true, data: { rules: [], conflicts: [] } })
  fx.publish.mockReset().mockResolvedValue({ success: true, data: { ruleId: 'rule-a', versionId: 'version-a' } })
})

afterEach(cleanup)

describe('友だち追加URLの決まりの公開画面の実動作', () => {
  it('足りない内容がある時は押すとサーバーの理由を出して公開せず、過去実績999を未来の対象人数として出さない', async () => {
    const { container } = render(React.createElement(FriendAddPublishV8))
    fireEvent.click(await screen.findByRole('button', { name: '有効にする' }))
    expect((await screen.findByRole('alert')).textContent).toContain('まだ有効にできません。本文が1文字以上必要です')
    expect(fx.publish).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('999')
  })

  it('公開可能のときは版ごとの冪等キーを付けて publish API を呼ぶ', async () => {
    fx.validate.mockResolvedValue({
      success: true,
      data: {
        canPublish: true,
        checks: [{ key: 'message', status: 'passed', label: '本文の確認', detail: '問題ありません' }],
      },
    })
    render(React.createElement(FriendAddPublishV8))
    const publishBtn = await screen.findByRole('button', { name: '有効にする' }) as HTMLButtonElement
    await waitFor(() => expect(publishBtn.disabled).toBe(false))
    fireEvent.click(publishBtn)
    await waitFor(() => expect(fx.publish).toHaveBeenCalledTimes(1))
    expect(fx.publish.mock.calls[0]?.[2]).toEqual(expect.stringMatching(/version-a/))
  })
})
