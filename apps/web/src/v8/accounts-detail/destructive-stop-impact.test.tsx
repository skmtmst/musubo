// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountDetailView } from './view'
const stop = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, lineAccounts: { ...actual.api.lineAccounts, deactivate: stop } } } })
import { StopDialog } from './dialogs'
afterEach(() => { cleanup(); vi.clearAllMocks() })
const account = { id: 'shop', name: '確認の店', isActive: true } as AccountDetailView
it('U04 停止前に登録された友だち数を明示する', () => {
  render(<StopDialog account={{ ...account, stats: { friendCount: 1284, activeScenarios: 0, messagesThisMonth: 0 } }} onClose={() => {}} onDone={() => {}} />)
  expect(screen.getByText('登録されている友だち：1,284人')).toBeTruthy()
})
it('U04 人数未取得を0人と言わず、停止を止めて読み直しを案内する', async () => {
  const reload = vi.fn(), close = vi.fn()
  render(<StopDialog account={account} onClose={close} onDone={reload} />)
  const dialog = screen.getByRole('dialog')
  const submit = within(dialog).getByRole('button', { name: '送受信を止める' }) as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  fireEvent.click(submit); expect(stop).not.toHaveBeenCalled()
  expect(within(dialog).getByText('友だちの人数を確認できません。読み直してから停止してください。')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '読み直す' }))
  expect(close).toHaveBeenCalledOnce(); expect(reload).toHaveBeenCalledOnce()
})
