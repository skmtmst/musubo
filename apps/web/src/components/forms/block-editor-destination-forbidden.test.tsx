// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { newBlockId } from '@line-crm/shared'
import BlockEditor from './block-editor'
import { EMPTY_REFS } from './form-refs'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

afterEach(cleanup)

it('回答の登録先に友だち情報欄を足す窓は、項目を見る権限が無い時に「見る権限がありません」を出し、作る道を出さない', () => {
  render(<BlockEditor block={{ id: newBlockId(), kind: 'input', type: 'text', name: 'q1', label: '質問' }} index={0} sections={[]}
    refs={{ ...EMPTY_REFS, restricted: { friendFields: true } }} selected onSelect={() => {}} onChange={() => {}} />)
  fireEvent.click(document.querySelector<HTMLElement>('button[aria-label^="友だち情報欄を足す"]')!)
  expect(screen.getByText('友だち情報欄を見る権限がありません')).toBeTruthy()
  expect(screen.queryByRole('link', { name: /作る/ })).toBeNull()
})
