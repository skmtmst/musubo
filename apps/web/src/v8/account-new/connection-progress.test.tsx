// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Step2Connect from './step2-connect'
import { LOGIN_ACKS, WEBHOOK_ACKS } from './logic'

const props = {
  values: { channelId: '1234567890', channelSecret: 'a'.repeat(32), providerId: '2000000001', loginChannelId: '1234567891', loginChannelSecret: 'b'.repeat(32) },
  fieldErrors: {}, touchedFields: {}, usesOtherTool: false,
  acks: Object.fromEntries([...WEBHOOK_ACKS, ...LOGIN_ACKS].map(ack => [ack.key, true])),
  onUpdate: vi.fn(), onValidateField: vi.fn(), onToggleAck: vi.fn(), onBackTo: vi.fn(), onNext: vi.fn(),
}
beforeEach(() => vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test'))
afterEach(() => { cleanup(); vi.unstubAllEnvs() })

it.each([1, 2, 3, 4])('入力中は現在の項目%sと全4項目を表示する', sub => {
  render(<Step2Connect {...props} sub={sub} />)
  expect(screen.getByText(`入力 ${sub} / 4`)).toBeTruthy()
})

it.each(['接続を確認中', '接続の確認が完了しました'])('%sでも入力の項目数は4を超えない', message => {
  // 登録画面は確認結果の表示時にsub=5を渡し、4つの入力欄を要約に畳む。
  render(<Step2Connect {...props} sub={5} result={<p role="status">{message}</p>} />)
  expect(screen.getByText('入力 4 / 4')).toBeTruthy()
  expect(screen.queryByText('入力 5 / 4')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe(message)
  const progress = screen.getByRole('progressbar', { name: '入力の進み具合' })
  expect(progress.getAttribute('aria-valuenow')).toBe('4')
  expect(progress.getAttribute('aria-valuemax')).toBe('4')
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getAllByRole('button', { name: /変更する$/ })).toHaveLength(4)
})
