// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EntityPickerField } from './entity-picker'
import EntitySelect from './entity-select'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

afterEach(cleanup)

it('候補を見る権限が無い時は、選んである値を「見る権限がありません」と出し、消えた・選び直してとは言わない', () => {
  render(<EntityPickerField label="答えを保存する先" noun="友だち情報欄" items={[]} value="field-saved" candidatesStatus="forbidden" onChange={() => {}} />)
  expect(screen.getByText('この友だち情報欄を見る権限がありません')).toBeTruthy()
  expect(screen.getByText('設定はそのまま残ります。')).toBeTruthy()
  expect(screen.queryByText(/選び直してください/)).toBeNull()
  expect(screen.queryByText(/読み込み中/)).toBeNull()
  expect(document.querySelector('[aria-invalid="true"]')).toBeNull()
})

it('複数選びの札も、候補を見る権限が無い時は「見る権限がありません」と出す', () => {
  render(<EntityPickerField multiple label="付けるタグ" noun="タグ" items={[]} value={['tag-a']} candidatesStatus="forbidden" onChange={() => {}} />)
  expect(screen.getByText('このタグを見る権限がありません')).toBeTruthy()
  expect(screen.queryByText('現在は選べません')).toBeNull()
})

it('種類つきの欄の窓は、権限が無い時に「見る権限がありません」を出し、作る道を出さない', () => {
  render(<EntitySelect kind="friend_field" aria-label="答えを保存する先" accountId="acc-1" value="field-saved" candidatesStatus="forbidden" onChange={() => {}} options={[{ value: '', label: '保存しない' }]} />)
  fireEvent.click(screen.getByRole('button', { name: /答えを保存する先/ }))
  expect(screen.getByText('友だち情報欄を見る権限がありません')).toBeTruthy()
  expect(screen.queryByRole('link', { name: /作る/ })).toBeNull()
})

it('種類の名前で呼ぶ欄を直接置いた時も、権限が無いと窓の中を「見る権限がありません」にし、作る道を出さない', () => {
  render(<EntityPickerField kind="friend_field" label="友だち情報に書く" noun="友だち情報欄" items={[]} value="field-saved" candidatesStatus="forbidden" createHref="/friend-fields/new" createLabel="友だち情報欄を作る" onChange={() => {}} />)
  expect(screen.getByText('この友だち情報欄を見る権限がありません')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /友だち情報に書く/ }))
  expect(screen.getByText('友だち情報欄を見る権限がありません')).toBeTruthy()
  expect(screen.queryByRole('link', { name: /作る/ })).toBeNull()
})
