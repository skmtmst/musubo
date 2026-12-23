// @vitest-environment happy-dom
/*
 * 複数を選ぶ窓の「見つからない〇〇を外す」行は、呼び出し側が種類の名前を渡した時だけ、
 * 読み込み中・失敗でない時だけ出す。閲覧のみでは押せない。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EntityMultiPickerDialog } from './entity-picker'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

afterEach(cleanup)

const items = [{ id: 'tag-a', name: '会員' }]

function open(props: Partial<React.ComponentProps<typeof EntityMultiPickerDialog>> = {}) {
  const onConfirm = vi.fn()
  render(<EntityMultiPickerDialog title="タグを選ぶ" items={items} initialIds={['tag-a', 'tag-gone']} onConfirm={onConfirm} onCancel={() => {}} {...props} />)
  return onConfirm
}

it('種類の名前を渡した時だけ、見つからない物を外す行を出し、外して確定できる', () => {
  const onConfirm = open({ missingNoun: 'タグ' })
  const row = screen.getByRole('checkbox', { name: '見つからないタグを外す' })
  fireEvent.click(row)
  fireEvent.click(screen.getByRole('button', { name: /選択する/ }))
  expect(onConfirm).toHaveBeenCalledWith(['tag-a'])
})

it('種類の名前を渡さない窓（候補をわざと絞る窓）では、外す行を出さない', () => {
  open()
  expect(screen.queryByRole('checkbox', { name: /見つからない/ })).toBeNull()
})

it('失敗を出している時は、種類の名前があっても外す行を出さない', () => {
  open({ missingNoun: 'タグ', error: 'タグを読み込めませんでした' })
  expect(screen.queryByRole('checkbox', { name: /見つからない/ })).toBeNull()
})

it('閲覧のみでは、見つからない物を外す行を押せない', () => {
  open({ missingNoun: 'タグ', readOnly: true })
  const row = screen.getByRole('checkbox', { name: '見つからないタグを外す' }) as HTMLButtonElement
  expect(row.disabled || row.getAttribute('aria-disabled') === 'true').toBe(true)
})
