// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { accountEmailFixtures } from '@line-crm/shared'
import { api } from '@/lib/api'
import { useStoreEmailInbox } from './use-store-email-inbox'
afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('一覧を店と受信元で分け、共有・他店・旧接続の行を混ぜない', async () => {
  const fixture = accountEmailFixtures('A'), other = accountEmailFixtures('B')
  vi.spyOn(api.accountEmail, 'inbox').mockResolvedValue({ success: true, data: { ...fixture.inbox, items: [...fixture.inbox.items, ...other.inbox.items, { ...fixture.inbox.items[0], connectionId: 'old' }] } })
  const hook = renderHook(() => useStoreEmailInbox('A', '', true, fixture.connected.connectionId))
  await waitFor(() => expect(hook.result.current.rows).toEqual(fixture.inbox.items))
})
it('受信元の確認が済んでいない間は一覧のAPIを呼ばない', () => {
  const list = vi.spyOn(api.accountEmail, 'inbox')
  renderHook(() => useStoreEmailInbox('A', '', false, 'connection'))
  expect(list).not.toHaveBeenCalled()
})
it('同じ店でも接続の世代が変わったら前の一覧と遅い応答を隠す', async () => {
  const fixture = accountEmailFixtures('A')
  let late!: (v: unknown) => void
  vi.spyOn(api.accountEmail, 'inbox').mockImplementationOnce(() => new Promise(resolve => { late = resolve as typeof late }))
    .mockResolvedValue({ success: true, data: { items: [], summary: { total: 0 } } })
  const hook = renderHook(({ connection }) => useStoreEmailInbox('A', '', true, connection), { initialProps: { connection: fixture.connected.connectionId } })
  hook.rerender({ connection: 'new' })
  expect(hook.result.current.rows).toEqual([])
  await waitFor(() => expect(hook.result.current.total).toBe(0))
  await act(async () => late({ success: true, data: fixture.inbox }))
  expect(hook.result.current.rows).toEqual([])
})
