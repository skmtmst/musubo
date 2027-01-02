// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'

const mocks = vi.hoisted(() => ({ saveNote: vi.fn(), overview: vi.fn() }))
vi.mock('@/lib/api/salon-charts', () => ({ salonChartsApi: mocks }))

import SalonChartNoteCard from './salon-chart-note-card'

afterEach(cleanup)

const refuse = (fields: Record<string, string>) => {
  const error = new ApiError(422, '入力内容を確認してください', 'validation_error', undefined)
  Object.assign(error, { fields })
  mocks.saveNote.mockRejectedValueOnce(error)
}

async function openAndSave() {
  render(<SalonChartNoteCard friendId="friend" accountId="account" note={null} previousNotes={[]} visitCountLabel={null} canEditNote onSaved={async () => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '編集する' }))
  const dialog = within(await screen.findByRole('dialog', { name: '毎回の注意を編集' }))
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: '書きかけの注意' } })
  fireEvent.click(dialog.getByRole('button', { name: '保存する' }))
  return dialog
}

it('毎回の注意が断られた理由を欄に結び付け、入力を残し、打ち直すと消す', async () => {
  refuse({ cautionNote: 'この文字は使えません' })
  const dialog = await openAndSave()
  await dialog.findByText('この文字は使えません')
  const field = dialog.getByRole('textbox') as HTMLTextAreaElement
  expect(field.value).toBe('書きかけの注意')
  expect(field.getAttribute('aria-invalid')).toBe('true')
  expect(dialog.getAllByText('この文字は使えません')).toHaveLength(1)
  fireEvent.change(field, { target: { value: '直した注意' } })
  await waitFor(() => expect(dialog.queryByText('この文字は使えません')).toBeNull())
})

it('要注意の選択が断られた理由も、その選択に結び付ける', async () => {
  refuse({ isAttention: '要注意を選び直してください' })
  const dialog = await openAndSave()
  await dialog.findByText('要注意を選び直してください')
  expect(dialog.getByRole('checkbox').getAttribute('aria-invalid')).toBe('true')
})

it('画面に無い欄の理由は、上の知らせに残す', async () => {
  refuse({ unknownField: '未知の理由' })
  const dialog = await openAndSave()
  expect(await dialog.findByRole('alert')).toBeTruthy()
  expect((dialog.getByRole('textbox') as HTMLTextAreaElement).value).toBe('書きかけの注意')
})
