// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FormActionConfig } from './action-editor'
import { EMPTY_REFS, type FormRefs } from './form-refs'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

afterEach(cleanup)

const restricted: FormRefs = { ...EMPTY_REFS, restricted: { friendFields: true } }

it('行うこと「友だち情報に書く」で項目を見る権限が無い時は、欄も窓も「友だち情報欄を見る権限がありません」と出す', () => {
  render(<FormActionConfig action={{ kind: 'friend_field', fieldId: 'ff-keep', value: '済み' }} refs={restricted} onChange={() => {}} />)
  expect(screen.getByText('この友だち情報欄を見る権限がありません')).toBeTruthy()
  expect(screen.queryByText(/友だち情報に書くを/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /友だち情報に書く/ }))
  expect(screen.getByText('友だち情報欄を見る権限がありません')).toBeTruthy()
})
