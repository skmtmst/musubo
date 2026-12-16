// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), summary: vi.fn(), upload: vi.fn() }))
vi.mock('@/lib/hq-media-api', async (original) => ({ ...(await original<typeof import('@/lib/hq-media-api')>()), hqMediaApi: api }))
import HqMediaPickerDialog from './hq-media-picker-dialog'

const item = { id: 'hqm-1', mediaId: 'm1', kind: 'image', filename: '年末.png', mimeType: 'image/png', sizeBytes: 1000, width: 10, height: 10, url: 'https://api.example.com/images/hq-media/a.png', folderId: null, source: 'upload', archivedAt: null, createdAt: '2026-12-16T00:00:00Z', deliveredAccountIds: [] }
beforeEach(() => {
  api.list.mockResolvedValue({ success: true, data: { items: [item], total: 1, limit: 20, offset: 0 } })
  api.summary.mockResolvedValue({ success: true, data: { total: 1, kindTotals: { image: 1, video: 0, audio: 0, file: 0 }, undeliveredTotal: 1, archivedTotal: 0, sizeBytes: 1000, ungroupedCount: 1, folders: [{ id: 'f1', name: 'バナー生成', color: null, displayOrder: 0, count: 0 }] } })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('統括の登録メディアの画像だけを並べ、選んだものを公開URLつきで返す', async () => {
  const onSelect = vi.fn()
  render(<HqMediaPickerDialog open onClose={() => {}} onSelect={onSelect} />)
  await screen.findByText('年末.png')
  expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ kind: 'image', folder: 'all', sort: 'newest' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '年末.png' }))
  fireEvent.click(screen.getByRole('button', { name: 'この画像を使う' }))
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'hqm-1', kind: 'image', mimeType: 'image/png', url: item.url, lineAccountId: null }))
})

it('「よく使う」では配ったアカウントの多い順に並べる', async () => {
  render(<HqMediaPickerDialog open onClose={() => {}} onSelect={() => {}} />)
  await screen.findByText('年末.png')
  fireEvent.click(screen.getByText('よく使う'))
  await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'usage', folder: 'all' })))
})
