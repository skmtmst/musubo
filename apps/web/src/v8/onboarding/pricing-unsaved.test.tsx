// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { requestUnsavedAction } from '@/lib/unsaved-action'

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock() }))

import OnboardingPricing from './pricing'

afterEach(() => { cleanup(); vi.clearAllMocks() })

test('料金確認で入力を変えたあとに画面を離れようとすると未保存の確認が出る', async () => {
  const onContinue = vi.fn(async () => {})
  const onContact = vi.fn(async () => {})
  render(<OnboardingPricing onContinue={onContinue} onContact={onContact} />)

  const input = screen.getByLabelText(/友だちの人数/) as HTMLInputElement
  fireEvent.change(input, { target: { value: '2800' } })

  const leaveAction = vi.fn()
  await act(async () => { requestUnsavedAction(leaveAction) })
  const dialog = await screen.findByRole('dialog', { name: '保存していない変更があります' })
  expect(dialog).toBeTruthy()
  expect(leaveAction).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
  expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
  expect(input.value).toBe('2800')
})
