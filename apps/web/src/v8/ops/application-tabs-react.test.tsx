// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NORMAL_MUSUBO_CONDITION } from '@line-crm/shared'

const state = vi.hoisted(() => ({ tab: '', access: 'writer', revise: vi.fn(), list: vi.fn() }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(state.tab),
}))
vi.mock('./use-ops-read-only', async (original) => ({ ...(await original<typeof import('./use-ops-read-only')>()), useOpsReadOnlyState: () => state.access }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api: {
  ops: { applications: { list: async () => ({ success: true, data: [] }) } },
  pricingConditions: { list: state.list, revise: state.revise, create: vi.fn() },
} }))
import ToastHost from '@/components/shared/toast'
import OpsApplications from './applications'

const special = { ...NORMAL_MUSUBO_CONDITION, id: 'special', conditionKey: 'special', internalName: '1年間無料', status: 'inactive' as const }
beforeEach(() => {
  state.tab = ''
  state.access = 'writer'
  state.list.mockReset().mockResolvedValue({ success: true, data: [special] })
  state.revise.mockReset().mockImplementation(async (_id, next) => {
    state.list.mockResolvedValue({ success: true, data: [{ ...special, ...next, id: 'special-2' }] })
    return { success: true, data: { ...special, ...next, id: 'special-2' } }
  })
})
afterEach(cleanup)

it('申込アカウントから利用条件へ進める', async () => {
  render(<OpsApplications />)
  expect((await screen.findByRole('tab', { name: '利用条件' })).getAttribute('href')).toBe('/ops/applications?tab=conditions')
  expect(state.list).not.toHaveBeenCalled()
})

it('利用条件のタブで有効にすると、有効になった事を知らせる', async () => {
  state.tab = 'tab=conditions'
  render(<><OpsApplications /><ToastHost /></>)
  fireEvent.click(await screen.findByRole('switch'))
  await waitFor(() => expect(state.revise).toHaveBeenCalledWith('special', expect.objectContaining({ status: 'active' })))
  expect(await screen.findByText('「1年間無料」を有効にしました。')).toBeTruthy()
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
})

it('閲覧のみの人は条件を変えられない', async () => {
  state.tab = 'tab=conditions'
  state.access = 'readonly'
  render(<OpsApplications />)
  fireEvent.click(await screen.findByRole('switch'))
  expect(state.revise).not.toHaveBeenCalled()
})
