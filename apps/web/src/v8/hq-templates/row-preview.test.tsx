// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
const get = vi.hoisted(() => vi.fn())
vi.mock('@/lib/hq-templates-api', () => ({ hqTemplatesApi: { get } }))
import HqTemplateRowPreview from './row-preview'
import type { HqTemplate } from '@/lib/hq-templates-api'
const row = (id: string) => ({ id, name: `案内${id}`, template_type: 'template', revision: 1, updated_at: '', description: null }) as HqTemplate
const detail = (id: string, text: string) => ({ template: row(id), definition: { template: { messageType: 'text', messageContent: text }, media: [] } })
const props = { onClose: vi.fn(), onEdit: vi.fn(), onDetail: vi.fn(), canEdit: true }
afterEach(() => { cleanup(); vi.resetAllMocks() })
it('遅れて届く前の行を今の行へ表示しない', async () => {
  let resolveFirst!: (data: unknown) => void
  get.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve })).mockResolvedValueOnce(detail('b', '今の本文'))
  const view = render(<HqTemplateRowPreview key="a" row={row('a')} {...props} />)
  view.rerender(<HqTemplateRowPreview key="b" row={row('b')} {...props} />)
  expect(await screen.findByText('今の本文')).toBeTruthy()
  await act(async () => { resolveFirst(detail('a', '古い本文')) })
  expect(screen.queryByText('古い本文')).toBeNull()
})
it('読み込み失敗はもう一度読めて、閲覧のみは編集を出さない', async () => {
  get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(detail('a', '読み直した本文'))
  render(<HqTemplateRowPreview row={row('a')} {...props} canEdit={false} />)
  await screen.findByText('見え方を読み込めませんでした')
  fireEvent.click(screen.getByRole('button', { name: /もう一度/ }))
  expect(await screen.findByText('読み直した本文')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '編集する' })).toBeNull()
})
it('違うIDの返事を受け取ったら本文を出さない', async () => {
  get.mockResolvedValue(detail('b', '別の本文'))
  render(<HqTemplateRowPreview row={row('a')} {...props} />)
  await waitFor(() => expect(screen.getByText('見え方を読み込めませんでした')).toBeTruthy())
  expect(screen.queryByText('別の本文')).toBeNull()
})
