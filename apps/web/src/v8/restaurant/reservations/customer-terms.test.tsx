// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountStyle } from '@line-crm/shared'
import ListView from './list'
import ReservationListDetailDrawer from './list-detail-drawer'
import { reservation, tables } from '../booking-kit/test-data'

vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account' }) }))
vi.mock('./use-ledger-floor', () => ({ useLedgerFloor: () => ({ floor: null, error: null, reload: vi.fn() }) }))
vi.mock('@/lib/restaurant-test-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>()
  return {
    ...actual,
    restaurantTestApi: {
      ...actual.restaurantTestApi,
      customerHistory: vi.fn().mockResolvedValue({ data: { visitCount: 2, visits: [{ starts_at: '2026-09-20T09:00:00Z' }] } }),
    },
  }
})
afterEach(cleanup)

it.each([
  ['standard', 'お客さま'], ['restaurant', 'お客さま'], ['salon', 'お客さま'],
  ['consult', '相談者'], ['lesson', '会員'], ['ec', 'お客さま'],
] as const)('%s の予約一覧は空の顧客カルテを出さず、詳細ドロワーで%sという言葉と伏せ字連絡先を使う', (style: AccountStyle, person: string) => {
  const lineRow = reservation('line', { customer_name: '架空の人', line_uid: 'private-line-id', customer_phone: '09012345678' })
  const phoneRow = reservation('phone', { customer_name: '別の人', line_uid: null, customer_phone: '09012345678' })
  const rows = [lineRow, phoneRow]
  const { container } = render(
    <>
      <ListView
        accountStyle={style}
        view="list"
        rows={rows}
        total={2}
        tables={tables}
        page={1}
        period="all"
        status="all"
        busy={false}
        canWrite={false}
        canImport={false}
        day={new Date()}
        onDay={vi.fn()}
        storeId="store"
        onView={vi.fn()}
        onPeriod={vi.fn()}
        onStatus={vi.fn()}
        onPage={vi.fn()}
        onImport={vi.fn()}
        onCreate={vi.fn()}
        onEdit={vi.fn()}
        onOpen={vi.fn()}
        onCancel={vi.fn()}
        onRestore={vi.fn()}
      />
      <ReservationListDetailDrawer
        accountStyle={style}
        reservation={lineRow}
        accountId="account"
        tables={tables}
        courses={[]}
        busy={false}
        canWrite={false}
        onClose={vi.fn()}
        onCancel={vi.fn()}
        onRestore={vi.fn()}
        onEdit={vi.fn()}
      />
    </>,
  )
  // 一覧側には常設の顧客カルテカードを出さず、ドロワー内にだけ顧客カルテと業種用語を出す
  expect(container.textContent).not.toContain('顧客カルテ')
  const dialog = screen.getByRole('dialog', { name: '予約の詳細' })
  expect(dialog.textContent).toContain('顧客カルテ')
  expect(dialog.textContent).toContain(person)
  expect(dialog.textContent).toContain('LINEと連携済み')
  expect(dialog.textContent).toContain('090-****-5678')
  expect(document.body.textContent).not.toContain('LINE UID')
  expect(document.body.textContent).not.toContain('名寄せ')
  expect(document.body.textContent).not.toContain('private-line-id')
  expect(document.body.textContent).not.toContain('09012345678')
})
