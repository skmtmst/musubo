// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const connector = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ api: { ecCommerce: { connector } } }))
import { useCustomerNotices } from './use-customer-notices'

afterEach(() => { cleanup(); connector.mockReset() })
const shop = (provider: string | null) => ({ success: true, data: { connector: provider ? { provider } : null } })

it.each([['ec_cube', true], ['shopify', false], [null, false]] as const)('つないだ先が %s の時は %s', async (provider, shown) => {
  connector.mockResolvedValue(shop(provider))
  const { result } = renderHook(() => useCustomerNotices('a'))
  expect(result.current).toBeNull()
  await waitFor(() => expect(result.current).toBe(shown))
})

it('読めなかった時は、今ある設定を隠さない', async () => {
  connector.mockRejectedValue(new Error('x'))
  const { result } = renderHook(() => useCustomerNotices('a'))
  await waitFor(() => expect(result.current).toBe(true))
})

it('アカウントを替えたら、前のアカウントの答えを使わない', async () => {
  connector.mockResolvedValueOnce(shop('ec_cube')).mockReturnValueOnce(new Promise(() => {}))
  const { result, rerender } = renderHook(({ id }) => useCustomerNotices(id), { initialProps: { id: 'a' } })
  await waitFor(() => expect(result.current).toBe(true))
  rerender({ id: 'b' })
  expect(result.current).toBeNull()
})
