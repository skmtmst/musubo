// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ list: vi.fn(), add: vi.fn(), resend: vi.fn(), remove: vi.fn(), gate: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, ops: { ...actual.api.ops, notifyEmails: { list: mocks.list, add: mocks.add, resend: mocks.resend, remove: mocks.remove } } } }
})
vi.mock('@/components/step-up-prompt', async (original) => ({ ...await original<object>(), useStepUpGate: () => ({ gate: mocks.gate, prompt: null }) }))
import { ApiError } from '@/lib/api'
import NotifyEmailsCard from './notify-emails'

const on = (email: string) => ({ email, state: 'on' as const })
const ok = (data: unknown) => ({ success: true, data })
const show = async (rows: unknown[], access: 'readonly' | 'writer' = 'writer') => { mocks.list.mockResolvedValue(ok(rows)); render(<NotifyEmailsCard access={access} />); await screen.findByText((rows[0] as { email: string }).email) }
const type = (value: string) => { fireEvent.change(screen.getByLabelText('追加するメールアドレス'), { target: { value } }); fireEvent.click(screen.getByRole('button', { name: '追加' })) }
beforeEach(() => { Object.values(mocks).forEach((mock) => mock.mockReset()) })
afterEach(cleanup)

it('形の違うアドレスと、もう入っているアドレスは送らない', async () => {
  await show([on('a@example.com')])
  type('b@example'); expect(await screen.findByText('メールアドレスを正しく入力してください')).toBeTruthy()
  type('A@example.com'); expect(await screen.findByText('このアドレスは、もう入っています')).toBeTruthy()
  expect(mocks.add).not.toHaveBeenCalled()
})

it('本人確認の後に追加し、確認待ちとして並ぶ。続けて押しても1回だけ送る', async () => {
  await show([on('a@example.com')])
  mocks.add.mockRejectedValueOnce(new ApiError(401, 'x', 'STEP_UP_REQUIRED')).mockResolvedValue(ok([on('a@example.com'), { email: 'b@example.com', state: 'waiting' }]))
  mocks.gate.mockResolvedValue('grant')
  type('b@example.com'); fireEvent.click(screen.getByRole('button', { name: /追加|送っています/ }))
  expect(await screen.findByText('確認待ち')).toBeTruthy()
  expect(mocks.gate).toHaveBeenCalledWith('ops_notify_email.add', 'メールの宛先を追加する')
  expect(mocks.add.mock.calls).toEqual([['b@example.com'], ['b@example.com', 'grant']])
  expect((screen.getByLabelText('追加するメールアドレス') as HTMLInputElement).value).toBe('')
})

it('送れなかった時は理由を出し、打った文字を残す', async () => {
  await show([on('a@example.com')])
  mocks.add.mockRejectedValue(new ApiError(502, 'x', 'MAIL_FAILED'))
  type('b@example.com')
  expect(await screen.findByText(/確認のメールを送れませんでした/)).toBeTruthy()
  expect((screen.getByLabelText('追加するメールアドレス') as HTMLInputElement).value).toBe('b@example.com')
})

it('外す前に確かめる。届く宛先が最後の1件の時と、閲覧のみの人は外せない', async () => {
  await show([on('a@example.com'), on('b@example.com')])
  mocks.remove.mockResolvedValue(ok([on('a@example.com')]))
  fireEvent.click(screen.getByRole('button', { name: /b@example.com を外す/ }))
  const dialog = await screen.findByRole('alertdialog')
  expect(mocks.remove).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '外す' })) })
  await waitFor(() => expect(screen.queryByText('b@example.com')).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: /a@example.com を外す/ }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  cleanup()
  await show([on('a@example.com'), on('b@example.com')], 'readonly')
  fireEvent.click(screen.getByRole('button', { name: /b@example.com を外す/ }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(mocks.remove).toHaveBeenCalledTimes(1)
})
