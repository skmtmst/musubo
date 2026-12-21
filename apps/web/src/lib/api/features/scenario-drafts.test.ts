import { afterEach, beforeAll, expect, it, vi } from 'vitest'

let api: typeof import('../index').api
beforeAll(async () => {
  process.env.NEXT_PUBLIC_API_URL = 'http://127.0.0.1:8816'
  ;({ api } = await import('../index'))
})
afterEach(() => vi.unstubAllGlobals())

it('未保存の下書きは正常な空応答で調べ、従来の下書きなし判定へ渡す', async () => {
  const fetchSpy = vi.fn(async (_input: unknown) => new Response(JSON.stringify({ success: true, data: null })))
  vi.stubGlobal('fetch', fetchSpy)
  await expect(api.scenarioDrafts.get('account-a', 'new:key')).rejects.toMatchObject({ status: 404, code: 'not_found' })
  const url = new URL(String(fetchSpy.mock.calls[0]?.[0]))
  expect(url.pathname).toBe('/api/scenario-drafts/new%3Akey')
  expect(url.searchParams.get('lineAccountId')).toBe('account-a')
  expect(url.searchParams.get('allowMissing')).toBe('1')
  expect(fetchSpy).toHaveBeenCalledTimes(1)
})

it('保存済みの内容と版をそのまま返す', async () => {
  const row = { version: 'version-1', content: { value: '書きかけ' } }
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: row }))))
  await expect(api.scenarioDrafts.get('account-a', 'new:key')).resolves.toEqual({ success: true, data: row })
})

it.each([403, 404, 500])('実際の取得失敗 %s を空へ変換しない', async status => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'failure' }), { status })))
  await expect(api.scenarioDrafts.get('account-a', 'new:key')).rejects.toMatchObject({ status })
})
