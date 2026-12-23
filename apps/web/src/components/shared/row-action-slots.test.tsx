// @vitest-environment happy-dom
import React from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import RowActionSlots from './row-action-slots'

afterEach(cleanup)

test('無い操作にも場所を残し、実際の操作だけをキーボード操作の対象にする', () => {
  const close = vi.fn()
  const { container } = render(<div role="table"><RowActionSlots slots={[null, <button key="close" onClick={close}>閉じた</button>, <button key="more">その他</button>]} /></div>)
  const slots = container.querySelectorAll('[data-row-action-slot]')
  expect(slots).toHaveLength(3)
  expect(slots[0].querySelector('button,a,[tabindex]')).toBeNull()
  expect(screen.getAllByRole('button')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '閉じた' }))
  expect(close).toHaveBeenCalledOnce()
})
