// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ApiError } from './api/transport/errors'
const mocks = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('./api', () => ({ ApiError, fetchApi: mocks.fetch }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn() }))
import { useCustomerDeletion } from './use-customer-deletion'
it('月謝契約で止まった削除は案内を表示し、確認を押し直しても送らない', async () => {
  mocks.fetch.mockRejectedValue(new ApiError(409, '月謝の契約を確認してください', 'deletion_monthly_contract_retained'))
  const { result } = renderHook(() => useCustomerDeletion(vi.fn()))
  act(() => result.current.open({id:'sample',name:'見本',path:'/sample',kind:'friend_data'}))
  await act(() => result.current.confirm())
  expect(result.current.blocked).toBe(true)
  expect(result.current.error).toContain('月謝の契約')
  expect(result.current.error).not.toContain('データ構造')
  await act(() => result.current.confirm())
  expect(mocks.fetch).toHaveBeenCalledTimes(1)
})
