// @vitest-environment happy-dom
import { cleanup, act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { RegisterRestaurantStore } from './register-restaurant-store'
const fx = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), lock: undefined as string | undefined }))
vi.mock('@/components/shared/use-permission-lock-reason', () => ({ usePermissionLockReason: () => fx.lock }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: fx }))
vi.mock('@/components/shared/button', () => ({ default: ({ children, busy, lockedReason, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; lockedReason?: string }) => <button {...props} disabled={props.disabled || busy || !!lockedReason}>{children}</button> }))
vi.mock('@/components/shared/list-state', () => ({ default: ({ title, description, action }: { title: string; description?: string; action: ReactNode }) => <div>{title}<p data-testid="reason">{description}</p>{action}</div> }))
afterEach(cleanup)
beforeEach(() => { vi.resetAllMocks(); fx.lock = undefined; fx.get.mockResolvedValue({ success: true, data: { style: 'restaurant', version: 7 } }); fx.save.mockResolvedValue({ success: true }) })
it('今のアカウントの使い方を保存し、連打中は重複せず、成功後は読み直す', async () => {
  let resolve!: (value: unknown) => void
  fx.save.mockImplementation(() => new Promise(r => { resolve = r }))
  const reload = vi.fn().mockResolvedValue(undefined)
  render(<RegisterRestaurantStore accountId="current" role="owner" onCreated={reload} />)
  const button = screen.getByRole('button', { name: '店舗を登録する' })
  act(() => { fireEvent.click(button); fireEvent.click(button) })
  await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))
  expect(fx.save).toHaveBeenCalledWith('current', { expectedVersion: 7, style: 'restaurant' })
  expect((button as HTMLButtonElement).disabled).toBe(true)
  await act(async () => resolve({ success: true }))
  expect(reload).toHaveBeenCalledTimes(1)
  expect(screen.getByText('店舗を登録しました')).toBeTruthy()
})
it.each(['staff', 'viewer', null])('使い方を変更できない役割 %s は保存しない', role => {
  render(<RegisterRestaurantStore accountId="current" role={role} onCreated={vi.fn()} />)
  fireEvent.click(screen.getByRole('button'))
  expect(fx.get).not.toHaveBeenCalled()
  expect(fx.save).not.toHaveBeenCalled()
})
it('失敗を表示して再試行できる', async () => {
  fx.save.mockRejectedValueOnce(new Error('failed'))
  render(<RegisterRestaurantStore accountId="current" role="admin" onCreated={vi.fn().mockResolvedValue(undefined)} />)
  fireEvent.click(screen.getByRole('button'))
  await screen.findByText('店舗を登録できませんでした')
  expect(screen.getByTestId('reason').textContent).toContain('店舗の登録')
  fireEvent.click(screen.getByRole('button'))
  await screen.findByText('店舗を登録しました')
  expect(fx.save).toHaveBeenCalledTimes(2)
})

it('閲覧の代理ログインでは管理者でも保存しない', () => {
  fx.lock = '閲覧のみです'
  render(<RegisterRestaurantStore accountId="current" role="owner" onCreated={vi.fn()} />)
  fireEvent.click(screen.getByRole('button'))
  expect(fx.get).not.toHaveBeenCalled()
})
it('飲食店ではないアカウントには作成せずエラーを出す', async () => {
  fx.get.mockResolvedValue({ success: true, data: { style: 'salon', version: 7 } })
  render(<RegisterRestaurantStore accountId="current" role="owner" onCreated={vi.fn()} />)
  fireEvent.click(screen.getByRole('button'))
  await screen.findByText('店舗を登録できませんでした')
  expect(fx.save).not.toHaveBeenCalled()
})
