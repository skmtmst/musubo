// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'
import { ApiError } from '@/lib/api/transport/errors'
import { clearFeatureSettingsCache } from '@/lib/feature-settings-cache'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'

const f = vi.hoisted(() => ({ role: 'owner' as string | null, pathname: '/automations', accountId: 'a', features: {} as Record<string, boolean>, get: vi.fn(), save: vi.fn() }))
vi.mock('next/navigation', () => ({ usePathname: () => f.pathname }))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => ({ selectedAccountId: f.accountId, selectedAccount: null, loading: false }) }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => f.role }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, featureSettings: { ...actual.api.featureSettings, get: f.get, save: f.save } } }
})
import FeatureDisabledGate from './feature-disabled-gate'
import { FEATURE_DISABLED_EVENT } from '@/lib/api'

/** 中身は、機能がオフの間だけ、本物の画面と同じく読み込みの後に「オフ」の合図を出す。 */
function Page() {
  React.useEffect(() => {
    void Promise.resolve().then(() => act(() => {
      if (f.features.automations === false) window.dispatchEvent(new CustomEvent(FEATURE_DISABLED_EVENT, { detail: { featureId: 'automations', accountId: f.accountId } }))
    }))
  }, [])
  return <p>オートメーションの一覧</p>
}
const signIn = (role: 'owner' | 'staff' | 'viewer') => { f.role = role; rememberStaffIdentity({ id: role, tenantId: 'hq', role } as StaffMember) }
const open = async () => { render(<FeatureDisabledGate><Page /></FeatureDisabledGate>); await act(async () => {}) }
const turnOnButton = () => screen.getByRole('button', { name: 'オートメーションをオンにする' })

beforeEach(() => {
  f.pathname = '/automations'; f.accountId = 'a'; f.features = { automations: false, webinars: false }
  clearFeatureSettingsCache(); signIn('owner')
  f.get.mockImplementation(async () => ({ success: true, data: { features: { ...f.features }, version: 7 } }))
  f.save.mockImplementation(async (_account, data) => { f.features = { ...f.features, ...data.features }; return { success: true, data: { version: 8 } } })
})
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.resetAllMocks() })

describe('オートメーションがオフの店で画面を開いた時', () => {
  it('確かめてからオンにし、同じ画面のまま中身を出す。変えるのはこの機能だけ', async () => {
    await open()
    expect(screen.queryByText('オートメーションの一覧')).toBeNull()
    fireEvent.click(turnOnButton())
    expect(screen.getByRole('dialog', { name: 'オートメーションがオフになっています' }).textContent).toContain('また動き始めます。オフの間の分は送られません。')
    expect(f.save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'オンにする' }))
    await screen.findByText('オートメーションの一覧')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(f.save).toHaveBeenCalledTimes(1)
    expect(f.save).toHaveBeenCalledWith('a', { features: { automations: true }, expectedVersion: 7, reason: expect.stringContaining('オートメーション') })
    expect(f.features.webinars).toBe(false)
  })

  it('やめると何も変えず、案内を残す', async () => {
    await open()
    fireEvent.click(turnOnButton())
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(turnOnButton()).toBeTruthy()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('保存できなければ窓を閉じずに理由を出し、中身を出さない', async () => {
    f.save.mockRejectedValueOnce(new ApiError(409, 'ほかの担当者が先に変えました', 'version_conflict'))
    await open()
    fireEvent.click(turnOnButton())
    fireEvent.click(screen.getByRole('button', { name: 'オンにする' }))
    await screen.findByRole('alert')
    expect(screen.queryByText('オートメーションの一覧')).toBeNull()
  })

  it.each(['staff', 'viewer'] as const)('%s は押せず、理由が分かる', async role => {
    signIn(role)
    await open()
    const button = turnOnButton()
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('ほかの店の設定が保存されても、この店の案内は外さない', async () => {
    await open()
    f.features.automations = true
    const { FEATURE_SETTINGS_UPDATED_EVENT } = await import('@/lib/feature-settings-event')
    act(() => { window.dispatchEvent(new CustomEvent(FEATURE_SETTINGS_UPDATED_EVENT, { detail: { accountId: 'b' } })) })
    expect(turnOnButton()).toBeTruthy()
  })
})

it('確認の要る機能は、その場でオンにせず機能設定へ案内する', async () => {
  f.pathname = '/webinars'
  await open()
  act(() => { window.dispatchEvent(new CustomEvent(FEATURE_DISABLED_EVENT, { detail: { featureId: 'webinars', accountId: 'a' } })) })
  expect(screen.getByRole('link', { name: '機能設定を開く' }).getAttribute('href')).toBe('/settings')
  expect(screen.queryByRole('button', { name: /をオンにする/ })).toBeNull()
})
