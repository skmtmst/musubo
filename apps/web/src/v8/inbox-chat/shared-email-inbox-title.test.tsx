// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PageChromeProvider, usePageChrome } from '@/components/shell/page-chrome'

vi.mock('next/navigation', () => ({
  usePathname: () => '/hq/inbox',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {} }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffIdentity: () => null,
  effectiveStaffRole: () => 'owner',
}))

import SharedEmailInbox from './shared-email-inbox'

afterEach(cleanup)

function ChromeTitleProbe() {
  const { title } = usePageChrome()
  return <output data-testid="chrome-title">{title ?? ''}</output>
}

it('統括の共有メール画面で上の帯の画面名に「共有メール」を設定する', () => {
  render(
    <PageChromeProvider>
      <ChromeTitleProbe />
      <SharedEmailInbox />
    </PageChromeProvider>,
  )
  expect(screen.getByTestId('chrome-title').textContent).toBe('共有メール')
})
