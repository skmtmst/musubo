import { afterEach, expect, it, vi } from 'vitest'
import { fetchApi } from '../transport/request'
import { broadcastsMethods } from './broadcasts'

vi.mock('../transport/request', () => ({ fetchApi: vi.fn() }))

afterEach(() => vi.clearAllMocks())

it('クーポンの配信候補用だけに配信可能の指定を送る', async () => {
  vi.mocked(fetchApi).mockResolvedValue({ success: true, data: [] })
  await broadcastsMethods.broadcastMessageAssets.list({ accountId: 'account/a', kind: 'coupon', deliverable: true })
  await broadcastsMethods.broadcastMessageAssets.list({ accountId: 'account/a', kind: 'coupon' })
  expect(vi.mocked(fetchApi).mock.calls.map(([url]) => url)).toEqual([
    '/api/broadcast-message-assets?lineAccountId=account%2Fa&kind=coupon&deliverable=1',
    '/api/broadcast-message-assets?lineAccountId=account%2Fa&kind=coupon',
  ])
})
