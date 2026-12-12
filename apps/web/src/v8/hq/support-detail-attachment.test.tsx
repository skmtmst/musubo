// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ read: vi.fn(), send: vi.fn() }))
const route = vi.hoisted(() => ({ id: 'req-1', role: 'owner' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams({ id: route.id }), usePathname: () => '/hq/support/detail' }))
vi.mock('next/link', () => ({ default: ({ href, children }: React.ComponentProps<'a'>) => <a href={href}>{children}</a> }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => route.role, loadStaffIdentity: async () => ({ success: true, data: { id: 'staff-demo', name: '見本担当', email: 'demo@example.com', role: 'owner' } }) }))
vi.mock('@/lib/hq-banners', () => ({ readFileAsBase64: (...args: unknown[]) => fixture.read(...args) }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    hqSupport: { ...actual.api.hqSupport,
      detail: async (id: string) => ({ success: true, data: { id, subject: '見本の問い合わせ', body: '見本の本文', status: 'open', kind: 'usage', ticketLabel: '#001', lineAccountId: null, createdAt: '2026-10-01T09:00:00Z', messages: [], canFollowUp: true } }),
      list: async () => ({ success: true, data: [] }), context: async () => ({ success: true, data: { accounts: [] } }),
      followUp: (...args: unknown[]) => fixture.send(...args),
    }, tenants: { ...actual.api.tenants, me: async () => ({ success: true, data: { name: '見本本部' } }) },
  } }
})
import HqSupportDetailV8 from './support-detail'

beforeEach(() => {
  vi.resetAllMocks(); route.id = 'req-1'; route.role = 'owner'
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:demo-image')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  fixture.send.mockResolvedValue({ success: true, data: {} })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const file = () => new File(['demo image'], 'demo.png', { type: 'image/png' })
async function compose() {
  await screen.findByText('見本の問い合わせ')
  fireEvent.change(screen.getByRole('textbox', { name: /続きを送る/ }), { target: { value: '画像も見てください' } })
  return document.querySelector('input[type="file"]') as HTMLInputElement
}

it('画像を読み終えるまで本文だけを送らず、読み終えた添付と一緒に送る', async () => {
  let finish!: (value: string) => void
  fixture.read.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  render(<HqSupportDetailV8 />)
  const input = await compose()
  const send = screen.getByRole('button', { name: '送る', exact: true }) as HTMLButtonElement
  fireEvent.change(input, { target: { files: [file()] } })
  await waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(1))
  expect(send.disabled).toBe(true)
  fireEvent.click(send)
  expect(fixture.send).not.toHaveBeenCalled()
  await act(async () => { finish('ZGVtbyBpbWFnZQ==') })
  await waitFor(() => expect(send.disabled).toBe(false))
  fireEvent.click(send)
  await waitFor(() => expect(fixture.send).toHaveBeenCalledWith('req-1', { body: '画像も見てください', attachments: [{ mimeType: 'image/png', data: 'ZGVtbyBpbWFnZQ==' }] }))
})

it('読込中の追加選択を受け付けず、枚数上限の確認をすり抜けない', async () => {
  let finish!: (value: string) => void
  fixture.read.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  render(<HqSupportDetailV8 />)
  const input = await compose()
  fireEvent.change(input, { target: { files: [file()] } })
  await waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(1))
  fireEvent.change(input, { target: { files: [new File(['other'], 'other.png', { type: 'image/png' })] } })
  expect(fixture.read).toHaveBeenCalledTimes(1)
  await act(async () => { finish('ZGVtbw==') })
  await screen.findByRole('img', { name: 'demo.png' })
})

it('読込失敗では添付を足さず、本文を残してもう一度画像を選べる', async () => {
  fixture.read.mockRejectedValueOnce(new Error('unreadable')).mockResolvedValueOnce('ZGVtbw==')
  render(<HqSupportDetailV8 />)
  let input = await compose()
  fireEvent.change(input, { target: { files: [file()] } })
  await screen.findByText('画像を読み取れませんでした')
  expect((screen.getByRole('textbox', { name: /続きを送る/ }) as HTMLTextAreaElement).value).toBe('画像も見てください')
  expect(fixture.send).not.toHaveBeenCalled()
  input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file()] } })
  await screen.findByRole('img', { name: 'demo.png' })
})

it('別の問い合わせへ移った後の遅い読込から画像URLを作らない', async () => {
  let finish!: (value: string) => void
  fixture.read.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const view = render(<HqSupportDetailV8 />)
  const input = await compose()
  fireEvent.change(input, { target: { files: [file()] } })
  await waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(1))
  route.id = 'req-2'; view.rerender(<HqSupportDetailV8 />)
  await act(async () => { finish('ZGVtbw==') })
  expect(URL.createObjectURL).not.toHaveBeenCalled()
  expect(screen.queryByRole('img', { name: 'demo.png' })).toBeNull()
  expect(fixture.send).not.toHaveBeenCalled()
})


it('読込中に閲覧だけへ変わったら、画像URLを作らず送らない', async () => {
  let finish!: (value: string) => void
  fixture.read.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const view = render(<HqSupportDetailV8 />)
  const input = await compose()
  fireEvent.change(input, { target: { files: [file()] } })
  await waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(1))
  route.role = 'viewer'; view.rerender(<HqSupportDetailV8 />)
  await act(async () => { finish('ZGVtbw==') })
  expect(URL.createObjectURL).not.toHaveBeenCalled()
  expect(fixture.send).not.toHaveBeenCalled()
})
