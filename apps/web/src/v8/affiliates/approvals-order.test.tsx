// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ApprovalsTab from './approvals'

const items = vi.hoisted(() => [
  { eventId: 'new', friendName: '新しい成果', createdAt: '2026-10-08T00:00:00Z', approvalStatus: 'pending' },
  { eventId: 'old', friendName: '古い成果', createdAt: '2026-10-01T00:00:00Z', approvalStatus: 'pending' },
])
const approve = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, conversionApprovals: { ...actual.api.conversionApprovals, holdDays: async () => ({ success: true, data: {} }), approve } } }
})
vi.mock('./display', async (original) => ({
  ...await original<typeof import('./display')>(),
  listAllConversionApprovals: async (status: string) => ({ items: items.filter(i => i.approvalStatus === status), truncated: false }),
}))
afterEach(() => { cleanup(); approve.mockReset() })
it('WEB-002：承認待ちの成果は古い順に表示する', async () => {
  render(<ApprovalsTab />)
  await waitFor(() => expect(screen.getByText('古い成果')).toBeTruthy())
  const names = [...document.querySelectorAll('tbody tr')].map(row => row.textContent)
  expect(names[0]).toContain('古い成果')
  expect(names[1]).toContain('新しい成果')
})

it('承認ボタンを連続で押しても承認要求は1回しか送らない', async () => {
  let resolveApprove!: (value: unknown) => void
  approve.mockImplementationOnce(() => new Promise((resolve) => { resolveApprove = resolve }))
  render(<ApprovalsTab />)
  const [button] = await screen.findAllByRole('button', { name: '認める' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(approve).toHaveBeenCalledTimes(1)
  expect(button.getAttribute('aria-busy')).toBe('true')
  resolveApprove({ success: true })
  await waitFor(() => expect(button.getAttribute('aria-busy')).toBeNull())
})
