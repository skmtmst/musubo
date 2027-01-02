// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WizardSteps } from './chrome'

afterEach(cleanup)

it.each([['案内ボタン・フォームに戻る', 'cta'], ['通知に戻る', 'notifications']] as const)('済んだ手順の印から戻れて、手順の下に設定済みの内容を重ねて出さない：%s', (name, key) => {
  const onSelect = vi.fn()
  render(<WizardSteps current="basic" stateOf={step => step === 'basic' ? 'current' : 'done'} onSelect={onSelect} />)
  fireEvent.click(screen.getByRole('button', { name }))
  expect(onSelect).toHaveBeenCalledWith(key)
  expect(screen.queryByRole('list', { name: '設定済みの内容' })).toBeNull()
})
