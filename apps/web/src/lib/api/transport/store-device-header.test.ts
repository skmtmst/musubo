// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchApi } from './request'
import { clearApiReadCache } from './read-cache'
import {
  clearStoreDeviceOperatorAndLock,
  setStoreDeviceOperator,
} from '@/lib/store-device-operator-state'

describe('fetchApi の店舗端末担当者ヘッダ配線', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    clearApiReadCache()
    clearStoreDeviceOperatorAndLock()
    localStorage.clear()
    sessionStorage.clear()
    localStorage.setItem('lh_csrf', 'csrf-sample-token')
    fetchMock.mockReset()
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ success: true, data: { ok: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    clearStoreDeviceOperatorAndLock()
    vi.unstubAllGlobals()
  })

  it('担当者が選ばれているとき、更新系リクエストには X-Store-Device-Operator-Id を付け、GET には付けない', async () => {
    setStoreDeviceOperator({
      id: 'staff-tanaka',
      name: '田中',
      storeId: 'store-shibuya',
    })

    await fetchApi('/api/restaurant-test/reservations/res-1?account_id=acc-1', {
      method: 'PATCH',
      body: JSON.stringify({ expectedVersion: 1, guestCount: 3 }),
    })
    await fetchApi('/api/restaurant-test/reservations/res-1/attendance?account_id=acc-1', {
      method: 'POST',
      body: JSON.stringify({ action: 'visited', expectedVersion: 1, requestId: 'req-1' }),
    })
    await fetchApi('/api/restaurant-test/reservations/day?account_id=acc-1&storeId=store-shibuya&date=2026-10-01')

    expect(fetchMock).toHaveBeenCalledTimes(3)
    const patchHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers as HeadersInit)
    const postHeaders = new Headers(fetchMock.mock.calls[1]?.[1]?.headers as HeadersInit)
    const getHeaders = new Headers(fetchMock.mock.calls[2]?.[1]?.headers as HeadersInit)

    expect(patchHeaders.get('X-Store-Device-Operator-Id')).toBe('staff-tanaka')
    expect(postHeaders.get('X-Store-Device-Operator-Id')).toBe('staff-tanaka')
    expect(getHeaders.get('X-Store-Device-Operator-Id')).toBeNull()
  })
})
