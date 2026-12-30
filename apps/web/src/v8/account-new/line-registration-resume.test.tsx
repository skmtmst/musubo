// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'

const nav = vi.hoisted(() => ({ query: 'resume=pricing', role: 'owner' as string | null }))
vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => nav.role,
}))

import LineRegistrationResume from './line-registration-resume'

beforeEach(() => {
  nav.query = 'resume=pricing'
  nav.role = 'owner'
  forgetStaffIdentity()
  forgetSessionSnapshot()
})
afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  forgetSessionSnapshot()
})

describe('/hq/onboarding/line の権限案内', () => {
  it('オーナーと管理者は料金確認への再開リンクをそのまま押せる', () => {
    rememberStaffIdentity({ id: 'owner-1', name: 'オーナー', role: 'owner', readOnly: false, accountScope: 'all' })
    render(<LineRegistrationResume />)
    expect(screen.getByRole('link', { name: /LINE登録を再開する/ }).getAttribute('href')).toBe('/hq/onboarding/pricing')
    expect(screen.queryByText(/閲覧のみで見ています/)).toBeNull()
  })

  it('閲覧のみの人は閲覧のみの帯と灰色ボタン＋理由の吹き出しになる', () => {
    nav.role = 'viewer'
    rememberStaffIdentity({ id: 'viewer-1', name: '閲覧', role: 'staff', readOnly: true, roleBundle: 'view_only', accountScope: 'all' })
    render(<LineRegistrationResume />)
    expect(screen.getByText('閲覧のみで見ています。変えたい時は統括の管理者に頼んでください。')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /LINE登録を再開する/ })).toBeNull()
    const btn = screen.getByRole('button', { name: /LINE登録を再開する/ })
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(btn.hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.pointerEnter(btn, { pointerType: 'mouse' })
    expect(screen.getByRole('tooltip').textContent).toBe('閲覧のみのため変更できません。オーナーか管理者に頼んでください。')
  })

  it('運営の代理閲覧中は代理ログインの帯と灰色ボタン＋代理閲覧の理由になる', () => {
    nav.role = 'owner'
    rememberStaffIdentity({ id: 'ops-1', name: '運営', role: 'owner', readOnly: true, accountScope: 'all' })
    rememberSessionSnapshot({ impersonation: { mode: 'read' } } as unknown as Parameters<typeof rememberSessionSnapshot>[0])
    const view = render(<LineRegistrationResume />)
    expect(view.container.querySelector('[data-read-only-notice]')?.textContent).toContain(
      '代理ログイン（閲覧）中のため変更できません。書き込みに切り替えてから操作してください。',
    )
    const btn = screen.getByRole('button', { name: /LINE登録を再開する/ })
    expect(btn.hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.pointerEnter(btn, { pointerType: 'mouse' })
    expect(screen.getByRole('tooltip').textContent).toBe(
      '代理ログイン（閲覧）中のため変更できません。書き込みに切り替えてから操作してください。',
    )
  })
})
