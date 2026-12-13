// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EVENT_DEFAULT_DRAFT } from '@/components/events/event-draft-shared'
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), useSearchParams: () => new URLSearchParams('id=event-a') }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a', selectedAccount: { id: 'a', name: '見本の店' }, accounts: [{ id: 'a', name: '見本の店' }] }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/v8/booking-payments/public/menu-payment/index', () => ({ PaymentSideCard: () => null, PaymentUnconnectedSideCard: () => null, MenuPaymentCard: () => null, useMenuPayment: () => ({ dirty: false }) }))
vi.mock('./makeup-rule-section', () => ({ MakeupRuleSection: () => null }))
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), api: { tags: { list: async () => ({ success: true, data: [] }) } }, eventsApi: {
  getEvent: async () => ({ ...EVENT_DEFAULT_DRAFT, id: 'event-a', name: '体験イベント', lifecycle_status: 'draft', version: 1 }),
  listSlots: async () => ({ items: [] }), getBookingSummary: async () => ({ confirmed: 0, totalCapacity: 0 }),
} }))
import EventEdit from './edit'
afterEach(cleanup)
it('注意事項を読んだ後に、ページ末尾で概要を保存できる', async () => {
  const view = render(<EventEdit />)
  const save = await screen.findByRole('button', { name: '概要を保存する' })
  const notes = view.container.querySelector('#ev-edit-notes')!
  expect(notes).not.toBeNull()
  expect(notes.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
