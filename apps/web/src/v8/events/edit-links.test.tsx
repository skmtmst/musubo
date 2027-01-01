// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams([['id', 'ev#1&extra=2']]),
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  usePathname: () => '/events/edit',
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api/helpers/events', () => ({
  eventsApi: { getEvent: async () => ({ name: '体験会' }) },
}))
vi.mock('./lifecycle-section', () => ({ default: () => <div>公開状態</div> }))
vi.mock('./booking-status', () => ({ default: () => <div>申込集計</div> }))
vi.mock('./edit-form', () => ({ default: () => <div>編集フォーム</div> }))

import EventEditV8 from './edit'

afterEach(() => {
  cleanup()
  nav.push.mockReset()
})

it('イベント編集の関連画面リンクは記号を含むイベントIDをURLエンコードする', async () => {
  render(<EventEditV8 />)
  const encoded = encodeURIComponent('ev#1&extra=2')
  const reviewLink = await screen.findByRole('link', { name: '変更の影響を確認' })
  expect(reviewLink.getAttribute('href')).toBe(`/events/change-review?id=${encoded}`)

  fireEvent.click(screen.getByRole('button', { name: 'イベントのその他の操作' }))
  const previewItem = await screen.findByRole('menuitem', { name: 'お客様表示を確認' })
  expect(previewItem.getAttribute('href') ?? '').toContain(`id=${encoded}`)
  const bookingsItem = screen.getByRole('menuitem', { name: '申込の一覧を見る' })
  expect(bookingsItem.getAttribute('href') ?? '').toContain(`id=${encoded}`)
})
