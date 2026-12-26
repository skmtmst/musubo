// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  archiveImpact: vi.fn(),
  get: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliates: {
        ...actual.api.affiliates,
        archiveImpact: fx.archiveImpact,
        get: fx.get,
      },
    },
  }
})

import { AffiliateArchiveDialog } from '@/v8/affiliates/dialogs'

beforeEach(() => {
  fx.get.mockReset().mockResolvedValue({ success: true, data: { id: 'aff-1', name: '紹介太郎', lineAccountId: 'acc-1' } })
  fx.archiveImpact.mockReset().mockResolvedValue({
    success: true,
    data: {
      affiliateId: 'aff-1',
      affiliateName: '紹介太郎',
      lifecycle: 'active',
      activeLinks: 2,
      unsettledConversions: 0,
      unsettledReward: 0,
      pendingConversions: 3,
      checkedAt: '2026-12-26T00:00:00.000Z',
    },
  })
})

afterEach(cleanup)

describe('アーカイブ確認の「ここを開く」遷移先', () => {
  it('対象紹介者の明細と承認待ちタブへ直接つなぎ、旧URLや成果地点へ飛ばさない', async () => {
    render(
      React.createElement(AffiliateArchiveDialog, {
        target: { id: 'aff-1', name: '紹介太郎' },
        accountId: 'acc-1',
        onClose: vi.fn(),
        onChanged: vi.fn(),
      }),
    )

    const dialog = await screen.findByRole('dialog')
    const links = await within(dialog).findAllByRole('link', { name: /ここを開く/ })
    const hrefs = links.map((link) => link.getAttribute('href') ?? '')
    expect(hrefs.some((h) => h.includes('/affiliates?affiliate=aff-1'))).toBe(true)
    expect(hrefs.some((h) => h.includes('tab=approvals&affiliate=aff-1'))).toBe(true)
    for (const h of hrefs) {
      expect(h).not.toBe('/conversions?tab=offers')
      expect(h).not.toBe('/conversions')
      expect(h).not.toBe('/affiliate-offers')
    }
  })
})
