// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ accounts: vi.fn(), health: vi.fn(), migrations: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), api: { health: { accounts: calls.accounts, getHealth: calls.health, migrations: calls.migrations, migrate: vi.fn() } } }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner' }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
import HealthPage from './page'

const NAME = 'とても長い名前の通常アカウント 渋谷本店 予約受付用'
const CHANNEL = '2001234567'

beforeEach(() => {
  calls.accounts.mockResolvedValue({ success: true, data: [{ id: 'a', name: NAME, channelId: CHANNEL, isActive: true }] })
  calls.health.mockResolvedValue({ success: true, data: { riskLevel: 'normal' } })
  calls.migrations.mockResolvedValue({ success: true, data: [] })
})
afterEach(() => cleanup())

it('アカウントの名前・チャネル番号・確認日時は1行で省略し、全文を title で読める', async () => {
  render(<HealthPage />)
  const name = await screen.findByText(NAME)
  expect(name.hasAttribute('data-truncated-text')).toBe(true)
  expect(name.getAttribute('title')).toBe(NAME)
  const channel = screen.getByText(`チャネル ${CHANNEL}`)
  expect(channel.hasAttribute('data-truncated-text')).toBe(true)
  expect(channel.getAttribute('title')).toBe(`チャネル ${CHANNEL}`)
  expect(screen.getByText(/^最終確認 /).hasAttribute('data-truncated-text')).toBe(true)
  const block = name.closest('[data-health-account-text]')
  expect(block?.className).toContain('min-w-0')
  expect(block?.parentElement?.className).toContain('min-w-0')
})
