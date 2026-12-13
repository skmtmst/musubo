import { afterEach, describe, expect, it, vi } from 'vitest'
import { LineHarness } from '../src/client.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('LineHarness default lineAccountId propagation', () => {
  it('propagates config.lineAccountId to tags, richMenus, trackedLinks, adPlatforms, staff, and images', async () => {
    const mockFetch = vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [] }),
    }))
    vi.stubGlobal('fetch', mockFetch)

    const client = new LineHarness({
      apiUrl: 'https://api.example.com',
      apiKey: 'lh_test',
      lineAccountId: 'acc-default',
    })

    await client.tags.list()
    await client.tags.create({ name: 'VIP' })
    await client.richMenus.list()
    await client.richMenus.setDefault('rm-1')
    await client.trackedLinks.list()
    await client.trackedLinks.create({ name: 'LP', originalUrl: 'https://example.com' })
    await client.adPlatforms.list()
    await client.staff.list()
    await client.images.upload({ data: 'iVBORw0KGgo=' })
    await client.images.delete('img-1.png')

    const calls = mockFetch.mock.calls.map(([url, init]) => ({
      url: String(url),
      method: (init as RequestInit | undefined)?.method ?? 'GET',
      body: (init as RequestInit | undefined)?.body ? JSON.parse(String((init as RequestInit).body)) : undefined,
    }))

    expect(calls).toEqual([
      { url: 'https://api.example.com/api/tags?lineAccountId=acc-default', method: 'GET', body: undefined },
      { url: 'https://api.example.com/api/tags', method: 'POST', body: { name: 'VIP', lineAccountId: 'acc-default' } },
      { url: 'https://api.example.com/api/rich-menus?accountId=acc-default', method: 'GET', body: undefined },
      { url: 'https://api.example.com/api/rich-menus/rm-1/default?accountId=acc-default', method: 'POST', body: undefined },
      { url: 'https://api.example.com/api/tracked-links?lineAccountId=acc-default', method: 'GET', body: undefined },
      { url: 'https://api.example.com/api/tracked-links', method: 'POST', body: { name: 'LP', originalUrl: 'https://example.com', lineAccountId: 'acc-default' } },
      { url: 'https://api.example.com/api/ad-platforms?lineAccountId=acc-default', method: 'GET', body: undefined },
      { url: 'https://api.example.com/api/staff?lineAccountId=acc-default', method: 'GET', body: undefined },
      { url: 'https://api.example.com/api/images?account_id=acc-default', method: 'POST', body: { data: 'iVBORw0KGgo=' } },
      { url: 'https://api.example.com/api/images/img-1.png?account_id=acc-default', method: 'DELETE', body: undefined },
    ])
  })

  it('allows per-call accountId overrides and leaves paths unscoped when no default is configured', async () => {
    const mockFetch = vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [] }),
    }))
    vi.stubGlobal('fetch', mockFetch)

    const withDefault = new LineHarness({
      apiUrl: 'https://api.example.com',
      apiKey: 'lh_test',
      lineAccountId: 'acc-default',
    })
    await withDefault.tags.list({ accountId: 'acc-override' })
    await withDefault.richMenus.list({ accountId: 'acc-override' })
    await withDefault.images.upload({ data: 'abc' }, { accountId: 'acc-override' })

    const withoutDefault = new LineHarness({
      apiUrl: 'https://api.example.com',
      apiKey: 'lh_test',
    })
    await withoutDefault.tags.list()
    await withoutDefault.richMenus.list()

    const urls = mockFetch.mock.calls.map(([url]) => String(url))
    expect(urls).toEqual([
      'https://api.example.com/api/tags?lineAccountId=acc-override',
      'https://api.example.com/api/rich-menus?accountId=acc-override',
      'https://api.example.com/api/images?account_id=acc-override',
      'https://api.example.com/api/tags',
      'https://api.example.com/api/rich-menus',
    ])
  })
})
