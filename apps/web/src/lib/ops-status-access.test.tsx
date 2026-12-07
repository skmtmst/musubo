// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { dashboardNotificationDestination } from '@/components/dashboard/notification-summary'
import { notificationDestination, notificationLinkLabel } from '@/v8/notifications/destination'
import { forgetSessionSnapshot, rememberSessionSnapshot } from './session-snapshot'
import { OPS_STATUS_PATH, opsStatusVisible, useOpsStatusVisible } from './ops-status-access'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const asOps = (mode: 'read' | 'write') =>
  rememberSessionSnapshot({ impersonation: { id: 'imp-1', tenantId: 't-1', mode } as never, unfamiliarAt: null, stepUpMethod: 'none' })
const asStore = () => rememberSessionSnapshot({ impersonation: null, unfamiliarAt: null, stepUpMethod: 'none' })
const healthNotice = { id: 'n1', eventType: 'account_health_warning', category: 'error' } as never

function Probe() {
  return <p data-testid="probe">{useOpsStatusVisible() ? '出す' : '出さない'}</p>
}

afterEach(() => { cleanup(); forgetSessionSnapshot() })

/*
 * 1204-1205 A34：運用状態（/emergency）の入口は、musubo の運営が代理で入っている時だけ出す。
 * 店の人（オーナー・管理者・担当者・閲覧のみ）には、役割にかかわらず出さない。
 */
describe('運用状態の入口を出す相手', () => {
  it('店の人のセッションとセッション未確認では出さず、運営の代理（閲覧・書き込み）では出す', () => {
    expect(OPS_STATUS_PATH).toBe('/emergency')
    expect(opsStatusVisible()).toBe(false)
    asStore()
    expect(opsStatusVisible()).toBe(false)
    asOps('read')
    expect(opsStatusVisible()).toBe(true)
    asOps('write')
    expect(opsStatusVisible()).toBe(true)
  })

  it('代理の開始・終了に合わせて描き直す', () => {
    asStore()
    const view = render(<Probe />)
    expect(view.getByTestId('probe').textContent).toBe('出さない')
    act(() => asOps('read'))
    expect(view.getByTestId('probe').textContent).toBe('出す')
    act(() => asStore())
    expect(view.getByTestId('probe').textContent).toBe('出さない')
  })

  it('接続の異常の知らせ：店の人はお知らせ一覧へ、運営の代理は運用状態へ', () => {
    asStore()
    expect(dashboardNotificationDestination(healthNotice)).toBe('/updates')
    expect(notificationDestination(healthNotice, { hqOrigin: true })).toBe('/updates?from=hq')
    expect(notificationLinkLabel(healthNotice)).toBe('詳細を見る')
    asOps('read')
    expect(dashboardNotificationDestination(healthNotice)).toBe('/emergency')
    expect(notificationDestination(healthNotice, { hqOrigin: true })).toBe('/emergency?from=hq')
    expect(notificationLinkLabel(healthNotice)).toBe('運用状態を開く')
  })
})
