// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => ({ allowed: true, loading: false, reason: null }),
}))

import QuickCreateV8 from '@/v8/auto-replies/quick-create'

beforeEach(() => {
  verifiedStaffRole('owner')
})

afterEach(cleanup)

describe('かんたんに作るの用語表示', () => {
  it('画面の文言で漢字表記の「全て」「友達」を使わない', async () => {
    render(React.createElement(QuickCreateV8, { accountId: 'acc-1', onClose: vi.fn(), onCreated: vi.fn() }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: '有効にして保存' }))
    expect(dialog.textContent).toContain('反応する言葉')
    expect(dialog.textContent).not.toMatch(/全て/)
    expect(dialog.textContent).not.toMatch(/友達/)
  })
})
