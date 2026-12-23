// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  editor: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('id=web-1'),
  usePathname: () => '/webinars/published',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [{ id: 'acc-1', name: 'テスト店' }], selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => true,
  usePermissionAccess: () => true,
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    webinarApi: {
      ...actual.webinarApi,
      get: mocks.get,
      editor: mocks.editor,
    },
  }
})

import PublishedWebinarPage from '@/app/webinars/published/page'

const activeWebinar = {
  id: 'web-1',
  accountId: 'acc-1',
  title: '春のオンライン説明会',
  status: 'active',
  schedule: [{ type: 'daily', time: '20:00' }],
  publicationState: 'always',
  publicationStartsAt: null,
  publicationEndsAt: null,
  registrationCount: 12,
  version: 2,
}

beforeEach(() => {
  mocks.get.mockReset().mockResolvedValue({ success: true, data: activeWebinar })
  mocks.editor.mockReset().mockResolvedValue({
    success: true,
    data: {
      webinar: activeWebinar,
      version: 2,
      publicPage: { url: 'https://liff.line.me/123/w/web-1' },
      viewingCondition: { label: '常時公開' },
      monitoring: { notificationFailures: 0, duplicateRegistrations: 0, deliveryErrors: 0 },
      steps: [],
      messages: [],
      actions: [],
      cta: null,
    },
  })
})

afterEach(cleanup)

describe('ウェビナー公開完了画面の実データ表示', () => {
  it('公開中のウェビナーではTimXlノードと実際の公開期間を表示し、固定ダミー値を出さない', async () => {
    const { container } = render(React.createElement(PublishedWebinarPage))
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith('web-1'))
    await waitFor(() => expect(container.querySelector('[data-design-node="TimXl"]')).not.toBeNull())
    expect(container.textContent).toContain('春のオンライン説明会')
    expect(container.textContent).toContain('対象')
    expect(container.textContent).toContain('常時公開')
    expect(container.textContent).not.toContain('申込 1,284')
  })

  it('未公開（下書き）のウェビナーでは公開完了として表示しない', async () => {
    mocks.get.mockResolvedValueOnce({ success: true, data: { ...activeWebinar, status: 'draft' } })
    const { container } = render(React.createElement(PublishedWebinarPage))
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith('web-1'))
    expect(await screen.findByText('このウェビナーは公開中ではありません。編集画面で状態を確認してください。')).toBeTruthy()
    expect(container.querySelector('[data-design-node="TimXl"]')).toBeNull()
  })
})
