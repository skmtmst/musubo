// @vitest-environment happy-dom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ScenarioReadScope } from './scenario-read-scope'
import { findPickerDialog } from '@/components/shared/entity-picker-test-helpers'

afterEach(cleanup)

it('店の候補を選んだだけでは切り替えず、確定してから試算と記録の店を変える', async () => {
  const change = vi.fn()
  function Scope() {
    const [value, setValue] = useState('')
    return <ScenarioReadScope accounts={[{ id: 'a', name: '本店' }, { id: 'b', name: '支店' }]} value={value}
      onChange={next => { change(next); setValue(next) }} />
  }
  render(<Scope />)
  expect(screen.getByText('店を選ぶと試算と記録が出ます')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'どの店で見るか' }))
  let dialog = await findPickerDialog()
  fireEvent.click(within(dialog).getByRole('radio', { name: '本店', exact: true }))
  expect(change).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル', exact: true }))
  expect(change).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'どの店で見るか' }))
  dialog = await findPickerDialog()
  fireEvent.click(within(dialog).getByRole('radio', { name: '支店', exact: true }))
  fireEvent.click(within(dialog).getByRole('button', { name: '選択する', exact: true }))
  expect(change).toHaveBeenCalledExactlyOnceWith('b')
  expect(screen.getByText('試算と記録の表示だけを切り替えます。')).toBeTruthy()
})
