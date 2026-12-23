// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import SenderSelect from './sender-select'
const name = 'ケンタ・本店のお問い合わせ担当（配送と商品についてのご相談窓口）'
vi.mock('@/lib/api/helpers/gap1', () => ({ lineSenderApi: { list: async () => ({ success: true, data: [{ id: 'sender', name: 'ケンタ・本店のお問い合わせ担当（配送と商品についてのご相談窓口）', status: 'active', visibility: 'all' }] }) } }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account', loading: false }) }))
afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('送り手が長くても、お客さまに表示する名前の全文を選択欄とは別に確認できる', async () => {
  render(<SenderSelect accountId="account" value="sender" onChange={vi.fn()} />)
  expect((await screen.findByLabelText('お客さまに表示する送り手')).textContent).toBe(name)
})
it('店名義を選ぶと「送り手なし」と誤解させず、店の名前で送ると分かる', async () => {
  render(<SenderSelect accountId="account" value="" onChange={vi.fn()} />)
  expect((await screen.findByLabelText('お客さまに表示する送り手')).textContent).toBe('店の名前')
})

it('有効候補にない送り手を残して送信せず、店名義へ戻す', async () => {
  const change = vi.fn()
  render(<SenderSelect accountId="account" value="deleted-sender" onChange={change} />)
  await waitFor(() => expect(change).toHaveBeenCalledWith(''))
})
