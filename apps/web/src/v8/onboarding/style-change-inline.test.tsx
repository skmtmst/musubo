// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ role: 'owner' as string | null, lock: undefined as string | undefined }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { name: '架空の店' } }) }))
vi.mock('@/lib/staff-role', () => ({ canManageRole: (role: string | null) => role === 'owner' || role === 'admin', useStaffRole: () => fx.role }))
vi.mock('@/components/shared/use-permission-lock-reason', () => ({ usePermissionLockReason: () => fx.lock }))

import { StyleChangeInline } from './public/style-entry/index'

const restaurant = { style: 'restaurant', styleSelected: true, version: 1, answers: {} }
beforeEach(() => {
  fx.role = 'owner'
  fx.lock = undefined
})
afterEach(cleanup)

it('今のスタイルを出し、押すとダッシュボードへ戻るスタイル選びの窓の URL になる', () => {
  render(<StyleChangeInline state={restaurant} onRetry={() => {}} />)
  const link = screen.getByRole('link', { name: 'スタイルを変更する' })
  const url = new URL(link.getAttribute('href')!, 'http://localhost')
  expect(url.pathname).toBe('/')
  expect(url.searchParams.get('setup')).toBe('0')
  expect(url.searchParams.get('setupReturn')).toBe('dashboard')
  expect(link.closest('[data-style-change-entry]')?.textContent).toBe('使い方：飲食店スタイルを変更する')
})

it.each([
  ['閲覧の人', 'viewer', undefined, 'この操作はオーナーか管理者だけができます。'],
  ['閲覧の代理ログイン', 'owner', '閲覧のみの代理ログイン中のため操作できません', '閲覧のみの代理ログイン中のため操作できません'],
])('%sには押せない形と理由を出し、行き先を持たない', (_name, role, lock, reasonText) => {
  fx.role = role
  fx.lock = lock
  render(<StyleChangeInline state={restaurant} onRetry={() => {}} />)
  const button = screen.getByRole('button', { name: 'スタイルを変更する' })
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(button.hasAttribute('data-permission-locked')).toBe(true)
  const reason = document.getElementById(button.getAttribute('aria-describedby')!.split(' ').at(-1)!)
  expect(reason?.textContent).toBe(reasonText)
  expect(screen.queryByRole('link', { name: 'スタイルを変更する' })).toBeNull()
})

it('役割が分かるまでは押せない', () => {
  fx.role = null
  render(<StyleChangeInline state={restaurant} onRetry={() => {}} />)
  expect((screen.getByRole('button', { name: 'スタイルを変更する' }) as HTMLButtonElement).disabled).toBe(true)
})

it.each([
  ['分からないスタイル', { state: { style: 'unknown_future_style', styleSelected: true } }],
  ['選んだかが真偽値でない状態', { state: { style: 'restaurant', styleSelected: 'yes' } }],
  ['読み込みの失敗', { state: null, error: new Error('unavailable') }],
])('%sは「標準」と言わず、確認できない形と読み直しを出す', (_name, props) => {
  const onRetry = vi.fn()
  render(<StyleChangeInline {...props} onRetry={onRetry} />)
  const entry = screen.getByRole('status')
  expect(entry.textContent).toContain('確認できませんでした')
  expect(entry.textContent).not.toContain('標準')
  expect(screen.queryByRole('link', { name: 'スタイルを変更する' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '使い方を読み直す' }))
  expect(onRetry).toHaveBeenCalledTimes(1)
})

it('読み込み中は何も出さない', () => {
  const view = render(<StyleChangeInline state={null} onRetry={() => {}} />)
  expect(view.container.textContent).toBe('')
})

it('まだ選んでいないときはそのとおりに出す', () => {
  render(<StyleChangeInline state={{ style: 'standard', styleSelected: false }} onRetry={() => {}} />)
  expect(screen.getByRole('link', { name: 'スタイルを変更する' })).toBeTruthy()
  expect(screen.getByText(/まだ選んでいません/)).toBeTruthy()
  expect(screen.queryByText(/標準/)).toBeNull()
})
