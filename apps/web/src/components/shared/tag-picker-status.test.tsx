// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import TagPickerField from './tag-picker-field'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

afterEach(cleanup)

const options = [{ id: 'tag-b', name: '別のタグ' }]

it('候補を読み終えて選んだタグが無い時だけ、「今は選べません」と出して赤くする', () => {
  render(<TagPickerField label="付けるタグ" accountId="acc-1" options={options} value={['tag-a']} candidatesStatus="ready" onChange={() => {}} />)
  expect(screen.getByText('タグは今は選べません')).toBeTruthy()
  expect(screen.getByRole('button', { name: /付けるタグ/ }).getAttribute('aria-invalid')).toBe('true')
})

it('読み込み中・失敗・権限なしの時は断定せず、赤くもしない', () => {
  const view = render(<TagPickerField label="付けるタグ" accountId="acc-1" options={[]} value={['tag-a']} candidatesStatus="loading" onChange={() => {}} />)
  expect(screen.getByText('読み込み中…')).toBeTruthy()
  view.rerender(<TagPickerField label="付けるタグ" accountId="acc-1" options={[]} value={['tag-a']} candidatesStatus="error" onChange={() => {}} />)
  expect(screen.getByText('タグを読み込めませんでした')).toBeTruthy()
  view.rerender(<TagPickerField label="付けるタグ" accountId="acc-1" options={[]} value={['tag-a']} candidatesStatus="forbidden" onChange={() => {}} />)
  expect(screen.getByText('このタグを見る権限がありません')).toBeTruthy()
  expect(screen.queryByText(/今は選べません/)).toBeNull()
  expect(screen.getByRole('button', { name: /付けるタグ/ }).getAttribute('aria-invalid')).toBeNull()
})
