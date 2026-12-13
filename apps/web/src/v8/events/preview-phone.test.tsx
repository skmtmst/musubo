// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true}}
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_CUSTOMER_LOOK } from '@line-crm/shared'
import { EVENT_DEFAULT_DRAFT } from '@/components/events/event-draft-shared'
const f=vi.hoisted(()=>({lookForbidden:false,name:'体験イベント',accountName:'見本の店',invalidSlot:false}))
beforeEach(()=>{f.lookForbidden=false;f.name='体験イベント';f.accountName='見本の店';f.invalidSlot=false})
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), useSearchParams: () => new URLSearchParams('id=event-a') }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a', selectedAccount: { id: 'a', name: f.accountName } }) }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ data: { style: 'lesson' } }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), api: { accountSettings: { getCustomerLook: async () => {if(f.lookForbidden)throw Object.assign(new Error('forbidden'),{status:403});return { success: true, data: { look: DEFAULT_CUSTOMER_LOOK } }} } }, eventsApi: {
  getEvent: async () => ({ ...EVENT_DEFAULT_DRAFT, id: 'event-a', name: f.name, venue_url: 'https://example.invalid/private-meeting' }),
  listSlots: async () => ({ items: [{ id: 'slot-a', is_active: 1, starts_at: '2099-01-01T01:00:00Z', ends_at: '2099-01-01T02:00:00Z', capacity: 10, active_count: 10 },...(f.invalidSlot?[{id:'invalid-slot',is_active:1,starts_at:'2099-01-01T01:00:00Z',ends_at:'2099-01-01T00:00:00Z',capacity:10,active_count:0}]:[])] }),
} }))
import Preview from './preview'
afterEach(cleanup)
it('保存済みのイベントを共通のスマホ枠と実際のLIFFの見本へ渡す', async () => {
  const view = render(<Preview />)
  const frame = await screen.findByTitle('イベントの予約の見本') as HTMLIFrameElement
  expect(view.container.querySelector('[data-liff-phone-frame]')).not.toBeNull()
  expect(view.container.querySelector('[data-line-preview-part="device-frame"]')?.hasAttribute('data-compact')).toBe(false)
  expect(view.container.querySelector('[data-phone-preview-scale]')).toBeNull()
  expect(screen.getByText('イベント予約')).toBeTruthy()
  expect(screen.getByText('見本の店')).toBeTruthy()
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
  expect(frame.getAttribute('src')).toBe('/customer-booking-preview/index.html')
  expect(view.container.querySelector('table')).toBeNull()
  const postMessage=vi.fn()
  Object.defineProperty(frame,'contentWindow',{value:{postMessage}})
  fireEvent.load(frame)
  expect(postMessage.mock.calls[0][0].event).toMatchObject({name:'体験イベント',slots:[{remaining:0,capacity:10}]})
  expect(JSON.stringify(postMessage.mock.calls[0][0])).not.toContain('private-meeting')
})

it('閲覧専用でも保存した内容を標準の見た目で確認できる',async()=>{
 f.lookForbidden=true
 render(<Preview />)
 await screen.findByTitle('イベントの予約の見本')
 expect(screen.getByText(/標準の見た目で表示しています/)).toBeTruthy()
})
it('上限内の長い題・店名と時刻不整合の枠があっても有効な枠を確認できる',async()=>{
 f.name='あ'.repeat(255);f.accountName='店'.repeat(255);f.invalidSlot=true
 render(<Preview />)
 const frame=await screen.findByTitle('イベントの予約の見本') as HTMLIFrameElement
 expect(screen.getByText(/開始・終了時刻が正しくない予約枠/)).toBeTruthy()
 const postMessage=vi.fn()
 Object.defineProperty(frame,'contentWindow',{value:{postMessage}})
 fireEvent.load(frame)
 expect(postMessage.mock.calls[0][0].accountName).toHaveLength(200)
 expect(postMessage.mock.calls[0][0].event.name).toHaveLength(255)
 expect(postMessage.mock.calls[0][0].event.slots).toHaveLength(1)
})
