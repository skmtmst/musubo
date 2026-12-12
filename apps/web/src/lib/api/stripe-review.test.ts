import { beforeAll, afterEach, expect, it, vi } from 'vitest'
let api: typeof import('../api').api
beforeAll(async () => {
  process.env.NEXT_PUBLIC_API_URL = 'https://worker.example.com'
  ;({ api } = await import('../api'))
})

afterEach(() => vi.unstubAllGlobals())
it('reads only the selected account and preserves the server cursor without exposing a write operation', async () => {
  const data = { items: [], hasMore: true, nextCursor: '1:2' }
  const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ success: true, data }), {
    headers: { 'content-type': 'application/json' },
  }))
  vi.stubGlobal('fetch', fetcher)
  expect((await api.operations.stripeReviews('a&cursor=9:9', '1:2')).data).toEqual(data)
  const url = new URL(String(fetcher.mock.calls[0]?.[0]), 'https://example.test')
  expect(url.pathname).toBe('/api/booking/admin/stripe-review')
  expect(url.searchParams.get('account_id')).toBe('a&cursor=9:9')
  expect(url.searchParams.getAll('cursor')).toEqual(['1:2'])
  expect(fetcher.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET')
})

it('propagates a load failure instead of returning an empty list', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    JSON.stringify({ success: false, error: 'payment_admin_unavailable' }),
    { status: 503, headers: { 'content-type': 'application/json' } },
  )))
  await expect(api.operations.stripeReviews('a')).rejects.toThrow()
})

it('omits the cursor on the first page', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(
    JSON.stringify({ success: true, data: { items: [], hasMore: false, nextCursor: null } }),
    { headers: { 'content-type': 'application/json' } },
  ))
  vi.stubGlobal('fetch', fetcher)
  await api.operations.stripeReviews('a')
  const url = new URL(String(fetcher.mock.calls[0]?.[0]), 'https://example.test')
  expect(url.searchParams.get('account_id')).toBe('a')
  expect(url.searchParams.has('cursor')).toBe(false)
})
