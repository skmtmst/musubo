import { beforeEach, expect, it, vi } from 'vitest'
const fetchApi = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ fetchApi }))
import { loadTemplateExamples } from './examples'
beforeEach(() => { fetchApi.mockReset() })
it.each(['restaurant', 'salon'])('%s は保存された業種を読み、業種の見本を共通4件より先に返す', async style => {
  fetchApi.mockImplementation(async (path: string) => path === '/api/templates/examples'
    ? { success: true, data: [{ id: 'common', name: '共通', body: '共通の本文' }] }
    : path.includes('/template-samples?')
      ? { success: true, data: { style, items: [{ key: 'specific', name: style, text: `${style}の本文`, preparation: '日時を確かめてください' }] } }
      : { success: true, data: { style } })
  const items = await loadTemplateExamples('account-1')
  expect(fetchApi).toHaveBeenCalledWith('/api/dashboard/style?account_id=account-1', undefined)
  expect(fetchApi).toHaveBeenCalledWith(`/api/dashboard/style/template-samples?account_id=account-1&style=${style}`)
  expect(items.map(item => item.name)).toEqual([style, '共通'])
  expect(items[0].body).toBe(`${style}の本文`)
})
it('業種が取得できないと標準を推測しない', async () => {
  fetchApi.mockResolvedValue({ success: true, data: {} })
  await expect(loadTemplateExamples('a')).rejects.toThrow()
})
it('業種別が0件でも共通の見本を残す', async () => {
  const common = { id: 'common', name: '共通の見本', body: '共通の本文' }
  fetchApi.mockImplementation(async (path: string) => path === '/api/templates/examples'
    ? { success: true, data: [common] } : path.includes('/template-samples?')
      ? { success: true, data: { style: 'ec', items: [] } } : { success: true, data: { style: 'ec' } })
  expect(await loadTemplateExamples('a')).toEqual([{ ...common, source: 'common' }])
})
it('壊れた業種別応答を0件扱いにしない', async () => {
  fetchApi.mockImplementation(async (path: string) => path === '/api/templates/examples'
    ? { success: true, data: [] } : path.includes('/template-samples?')
      ? { success: true, data: { style: 'salon', items: [{ key: 'broken' }] } } : { success: true, data: { style: 'salon' } })
  await expect(loadTemplateExamples('a')).rejects.toThrow()
})
