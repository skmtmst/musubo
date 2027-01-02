// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/*
  NEN配信を直接開いた時、外枠の待ち（題あり）から画面の待ち、中身へと替わる間、題を一度も消さない。
  画面の移り変わりを1つずつ記録して確かめる。
*/
const fixture = vi.hoisted(() => ({ accountId: 'account-1', release: [] as Array<() => void> }))
const held = vi.hoisted(() => <T,>(value: (accountId: string) => T) => (accountId: string) => new Promise(resolve => { fixture.release.push(() => resolve({ success: true, ...value(accountId) })) }))

vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fixture.accountId, selectedAccount: null }) }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  const range = { from: '2026-09-01', to: '2026-09-30' }
  const sent = (accountId: string) => ({
    id: `job-${accountId}`, campaignKey: 'arrival_check', label: '到着確認', friendId: 'friend-1', friendName: `${accountId}の友だち`,
    lineAccountName: '見本', scheduledAt: '2026-09-10 10:00:00', sentAt: '2026-09-10 10:00:01', status: 'sent', attempts: 1,
    unmetReason: null, unmetReasonCode: null, reaction: { value: null, state: 'unavailable', reason: '取得できません' }, version: 1, updatedAt: '2026-09-10 10:00:01',
  })
  return { ...actual, api: { ...actual.api,
    accountSettings: { ...actual.api.accountSettings, getTestRecipients: async () => ({ success: true, data: [] }) },
    nenCampaigns: { ...actual.api.nenCampaigns,
      settings: held(() => ({ data: [] })),
      columns: held(() => ({ data: [], pagination: { total: 0, limit: 200, offset: 0 } })),
      flowMetrics: held(() => ({ data: { range, summary: { active: 0, paused: 0, planned: 0, sent: 1, associatedConversions: 0, associatedConversionAmount: 0 }, flows: [] } })),
      columnMetrics: held(() => ({ data: { range, summary: { total: 0, sent: 0, drafts: 0, scheduled: 0, unread: null, associatedConversions: 0, associatedConversionAmount: 0 }, columns: [] } })),
      deliveries: held((accountId) => ({ data: { range: { days: 30, ...range }, summary: { pending: 0, processing: 0, sent: 1, skipped: 0, failed: 0, cancelled: 0, retryRequired: 0, unmetReasons: {} }, deliveries: [sent(accountId)], pagination: { total: 1, limit: 20, cursor: '0', nextCursor: null } } })),
      birthdayCoupon: held(() => ({ data: { isEnabled: true, codePrefix: 'NENBDAY', benefitLabel: '特典', discountAmount: 500, validityDays: 31, leapYearPolicy: 'feb28', updatedAt: '2026-09-01T00:00:00+09:00' } })),
    },
  } }
})

import PagePending, { PagePendingLayout } from '@/components/templates/page-pending'
import { routePendingForPath } from '@/lib/route-pending'
import NenCampaignsPage from './page'

let enter: () => void
/** 外枠と同じ順：確かめる間は共通の待ち、確かめ終えたら画面。 */
function Shell() {
  const [ready, setReady] = useState(false)
  enter = () => setReady(true)
  return <PagePendingLayout path="/nen-campaigns" {...routePendingForPath('/nen-campaigns')}>{ready ? <NenCampaignsPage /> : <PagePending />}</PagePendingLayout>
}
const titles = () => [...document.querySelectorAll('h1')].map(node => node.textContent).join('|')
const answerAll = () => act(async () => { for (const release of fixture.release.splice(0)) release(); await new Promise(resolve => setTimeout(resolve, 0)) })
let observer: MutationObserver

beforeEach(() => { fixture.accountId = 'account-1'; fixture.release = [] })
afterEach(() => { observer?.disconnect(); cleanup(); window.history.replaceState(null, '', '/') })

for (const tab of ['history', 'auto', 'columns', 'paused']) {
  it(`${tab}を直接開いても、題が消えず・二重にならず、店を替えた間も前の店の中身を出さない`, async () => {
    window.history.replaceState(null, '', `/nen-campaigns?tab=${tab}`)
    const view = render(<Shell />)
    const seen = [titles()]
    observer = new MutationObserver(() => { seen.push(titles()) })
    observer.observe(document.body, { subtree: true, childList: true, characterData: true })
    await act(async () => { enter() })
    expect(document.querySelector('[role="tab"]')).toBeNull()
    await answerAll()
    await waitFor(() => expect(document.querySelector('[role="tab"]')).toBeTruthy())
    if (tab === 'history') expect(document.body.textContent).toContain('account-1の友だち')

    fixture.accountId = 'account-2'
    view.rerender(<Shell />)
    await act(async () => {})
    expect(document.body.textContent).not.toContain('account-1の友だち')
    await answerAll()
    if (tab === 'history') expect(document.body.textContent).toContain('account-2の友だち')
    expect(seen.length).toBeGreaterThan(2)
    expect([...new Set(seen)]).toEqual(['NEN配信'])
  })
}
