import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('./api', () => ({ fetchApi: vi.fn() }))
import { fetchApi } from './api'
import { hqMediaApi } from './hq-media-api'

const request = vi.mocked(fetchApi)
beforeEach(() => { request.mockReset(); request.mockResolvedValue({ success: true, data: {} }) })

it('統括の登録メディアの一覧は、フォルダ・種類・並びをそのまま問い合わせに載せる', async () => {
  await hqMediaApi.list({ folder: 'f/1', kind: 'image', q: ' 年末 ', sort: 'usage', limit: 20, offset: 40 })
  expect(request).toHaveBeenLastCalledWith('/api/hq/media?folder=f%2F1&kind=image&q=%E5%B9%B4%E6%9C%AB&sort=usage&limit=20&offset=40')
  await hqMediaApi.list({ sort: 'newest' })
  expect(request).toHaveBeenLastCalledWith('/api/hq/media')
})

it('配る・名前を変える・消すは、対象のIDを符号にして送る', async () => {
  await hqMediaApi.deliver('hqm/1', ['a1', 'a2'])
  expect(request).toHaveBeenLastCalledWith('/api/hq/media/hqm%2F1/deliver', { method: 'POST', body: JSON.stringify({ lineAccountIds: ['a1', 'a2'] }) })
  await hqMediaApi.update('hqm/1', { folderId: null })
  expect(request).toHaveBeenLastCalledWith('/api/hq/media/hqm%2F1', { method: 'PATCH', body: JSON.stringify({ folderId: null }) })
  await hqMediaApi.remove('hqm/1')
  expect(request).toHaveBeenLastCalledWith('/api/hq/media/hqm%2F1', { method: 'DELETE' })
})
