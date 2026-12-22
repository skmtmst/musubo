// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import TemplateExamplePicker from './example-picker'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => null }))
afterEach(cleanup)
const examples = [{ id: 'style-sample:salon:care', name: '施術後のお手入れ', body: '施術後は保湿してください。', source: 'style' as const }, { id: 'common', name: '営業時間', body: '10時からです。', source: 'common' as const }]
it('一覧で選ぶだけでは本文に入れず、確定した時だけ選んだ見本を返す', () => {
  const onChoose = vi.fn()
  render(<TemplateExamplePicker examples={examples} error={false} allowed onRetry={vi.fn()} onChoose={onChoose} />)
  fireEvent.click(screen.getByRole('button', { name: '見本を選ぶ' }))
  const rows = screen.getAllByRole('radio')
  expect(rows.map(row => row.getAttribute('aria-label'))).toEqual(['施術後のお手入れ', '営業時間'])
  fireEvent.click(rows[0])
  expect(onChoose).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('選んだ候補の見え方')).toBeNull()
  expect(screen.getByText('施術後は保湿してください。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'この見本で作る' }))
  expect(onChoose).toHaveBeenCalledExactlyOnceWith(examples[0])
})
it('キャンセルは本文を変えない', () => {
  const onChoose = vi.fn()
  render(<TemplateExamplePicker examples={examples} error={false} allowed onRetry={vi.fn()} onChoose={onChoose} />)
  fireEvent.click(screen.getByRole('button', { name: '見本を選ぶ' }))
  fireEvent.click(screen.getAllByRole('radio')[0])
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(onChoose).not.toHaveBeenCalled()
})
it('取得失敗は読み直せる・0件は空の表示にする', () => {
  const onRetry = vi.fn()
  const view = render(<TemplateExamplePicker examples={null} error allowed onRetry={onRetry} onChoose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '見本を選ぶ' }))
  expect(screen.getByText('見本を読み込めませんでした')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  expect(onRetry).toHaveBeenCalledOnce()
  view.rerender(<TemplateExamplePicker examples={[]} error={false} allowed onRetry={onRetry} onChoose={vi.fn()} />)
  expect(screen.getByText('見本はありません')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'この見本で作る' }).hasAttribute('disabled')).toBe(true)
})
it('閲覧のみの入口は理由付きで止め、選択中に権限が変わっても確定できない', async () => {
  const onChoose = vi.fn()
  const view = render(<TemplateExamplePicker examples={examples} error={false} allowed onRetry={vi.fn()} onChoose={onChoose} />)
  fireEvent.click(screen.getByRole('button', { name: '見本を選ぶ' }))
  fireEvent.click(screen.getAllByRole('radio')[0])
  view.rerender(<TemplateExamplePicker examples={examples} error={false} allowed={false} onRetry={vi.fn()} onChoose={onChoose} />)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const button = screen.getByRole('button', { name: '見本を選ぶ' })
  expect(button.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(button)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(onChoose).not.toHaveBeenCalled()
})

it('抜粋は差し込みの日本語名で読み、確定時は元の本文を渡す', () => {
  const onChoose = vi.fn()
  const sample = { id: 'booking', name: '予約', body: '{{name}}さん、{{var.reservation_datetime}}のご案内です。' }
  render(<TemplateExamplePicker examples={[sample]} error={false} allowed onRetry={vi.fn()} onChoose={onChoose} />)
  fireEvent.click(screen.getByRole('button', { name: '見本を選ぶ' }))
  expect(screen.getByText('［名前］さん、［予約の日時］のご案内です。')).toBeTruthy()
  expect(screen.queryByText(/\{\{var\./)).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: '予約' }))
  fireEvent.click(screen.getByRole('button', { name: 'この見本で作る' }))
  expect(onChoose).toHaveBeenCalledExactlyOnceWith(sample)
})
