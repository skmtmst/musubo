// @vitest-environment happy-dom
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { StaffMember } from '@line-crm/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/lib/staff-identity-state', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/staff-identity-state')>(),
  readStaffIdentity: () => null,
  subscribeStaffIdentity: () => () => {},
}))

import { useDestinations } from './use-destinations'
import { MusubotWidget } from './widget'

const noop = () => {}
const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: '質問' })
const widget = (away: boolean) => <><input aria-label="画面の欄" /><MusubotWidget surface="desktop" screen="/broadcasts" away={away} /></>

beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: noop, removeEventListener: noop }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('書きかけの質問', () => {
  it('隠れて戻っても残り、画面で書いている人の焦点を取らない', () => {
    const { rerender } = render(widget(false))
    fireEvent.click(screen.getByRole('button', { name: 'むすぼんに聞く' }))
    expect(document.activeElement).toBe(field())
    fireEvent.change(field(), { target: { value: '書きかけ' } })
    rerender(widget(true))
    expect(screen.queryByRole('textbox', { name: '質問' })).toBeNull()
    screen.getByRole('textbox', { name: '画面の欄' }).focus()
    rerender(widget(false))
    expect(field().value).toBe('書きかけ')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '画面の欄' }))
  })

  it('日本語の変換をやめる Esc では、会話を閉じない', () => {
    render(widget(false))
    fireEvent.click(screen.getByRole('button', { name: 'むすぼんに聞く' }))
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true })
    expect(field()).toBeTruthy()
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: '質問' })).toBeNull()
  })
})

describe('画面を開くボタンを出す相手', () => {
  const canOpen = (identity: Partial<StaffMember> | null, href: string) => renderHook(() => useDestinations({
    screen: '/', phone: false, identity: identity as StaffMember | null, onMoved: noop, onHanded: noop,
  })).result.current.canOpen(href)

  it.each([
    ['オーナー', { role: 'owner', accountScope: 'all' }, '/accounts', true],
    ['オーナー', { role: 'owner', accountScope: 'all' }, '/hq/support', true],
    ['店だけの管理者', { role: 'admin', accountScope: 'assigned' }, '/accounts?tab=1', false],
    ['店だけの管理者', { role: 'admin', accountScope: 'assigned' }, '/hq', false],
    ['店だけの管理者', { role: 'admin', accountScope: 'assigned' }, '/staff', true],
    ['担当者', { role: 'staff', accountScope: 'assigned' }, '/staff', false],
  ] as const)('%s：%o は %s を %s', (_name, identity, href, expected) => {
    expect(canOpen(identity as Partial<StaffMember>, href)).toBe(expected)
  })

  it('本人の権限が分からない間は出さない', () => {
    expect(canOpen(null, '/friends')).toBe(false)
  })
})
