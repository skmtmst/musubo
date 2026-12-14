// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AllocationDialog } from './allocation-controls'
import type { Alloc } from './stock-types'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function ControlledDialog({
  initial = { ota: 8, line: 6, walkin: 6 },
  totalSeats = 20,
  reload,
  onChangeSpy,
  onSave = vi.fn(),
}: {
  initial?: Alloc
  totalSeats?: number
  reload?: () => void
  onChangeSpy?: (next: Alloc) => void
  onSave?: () => void
}) {
  const [allocation, setAllocation] = useState<Alloc>(initial)
  return (
    <AllocationDialog
      scope="standard"
      dateLabel="10月10日（土）"
      allocation={allocation}
      totalSeats={totalSeats}
      busy={false}
      error=""
      reload={reload}
      canRestore={false}
      restoreLabel="基本配分に戻す"
      onChange={(next) => {
        onChangeSpy?.(next)
        setAllocation(next)
      }}
      onClose={vi.fn()}
      onSave={onSave}
      onRestore={vi.fn()}
    />
  )
}

describe('AllocationDialog の数値入力と保存ボタンの制御', () => {
  it('数値欄が空でも押せて、0に変換せず未入力欄を示し、再入力で保存できる', async () => {
    const onChangeSpy = vi.fn()
    const onSave = vi.fn()
    render(<ControlledDialog onChangeSpy={onChangeSpy} onSave={onSave} />)
    const dialog = screen.getByRole('dialog', { name: '営業日の基本配分を変更' })
    const otaInput = within(dialog).getByRole('spinbutton', { name: '予約サイト（グルメサイト）' }) as HTMLInputElement
    const saveButton = within(dialog).getByRole('button', { name: '基本配分を保存' }) as HTMLButtonElement

    fireEvent.change(otaInput, { target: { value: '' } })

    expect(otaInput.value).toBe('')
    expect(onChangeSpy).not.toHaveBeenCalled()
    expect(saveButton.disabled).toBe(false)
    fireEvent.click(saveButton)
    expect(onSave).not.toHaveBeenCalled()
    expect(within(dialog).getByText(/保存できません/)).toBeTruthy()
    expect(otaInput.getAttribute('aria-invalid')).toBe('true')
    expect(within(dialog).getByRole('spinbutton', { name: 'LINEで受ける席数' }).getAttribute('aria-invalid')).not.toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(otaInput))

    fireEvent.change(otaInput, { target: { value: '7' } })

    expect(otaInput.value).toBe('7')
    expect(otaInput.getAttribute('aria-invalid')).not.toBe('true')
    expect(within(dialog).queryByText(/保存できません/)).toBeNull()
    expect(onChangeSpy).toHaveBeenLastCalledWith({ ota: 7, line: 6, walkin: 6 })
    expect(saveButton.disabled).toBe(false)
    fireEvent.click(saveButton)
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('非数値が渡っても NaN を欄に表示せず保存を止め、外からの値変更に追従する', () => {
    const onChange = vi.fn()
    const view = render(
      <AllocationDialog
        scope="standard"
        dateLabel="10月10日（土）"
        allocation={{ ota: Number.NaN, line: 6, walkin: 6 }}
        totalSeats={20}
        busy={false}
        error=""
        canRestore={false}
        restoreLabel="基本配分に戻す"
        onChange={onChange}
        onClose={vi.fn()}
        onSave={vi.fn()}
        onRestore={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: '営業日の基本配分を変更' })
    const otaInput = within(dialog).getByRole('spinbutton', { name: '予約サイト（グルメサイト）' }) as HTMLInputElement
    const saveButton = within(dialog).getByRole('button', { name: '基本配分を保存' }) as HTMLButtonElement

    expect(otaInput.value).toBe('')
    expect(saveButton.disabled).toBe(true)

    fireEvent.change(otaInput, { target: { value: '' } })
    view.rerender(
      <AllocationDialog
        scope="standard"
        dateLabel="10月10日（土）"
        allocation={{ ota: 5, line: 6, walkin: 6 }}
        totalSeats={20}
        busy={false}
        error=""
        canRestore={false}
        restoreLabel="基本配分に戻す"
        onChange={onChange}
        onClose={vi.fn()}
        onSave={vi.fn()}
        onRestore={vi.fn()}
      />,
    )

    expect(otaInput.value).toBe('5')
    expect(saveButton.disabled).toBe(false)
  })

  it('最新配分の確認が必要なときは保存できない理由を出す', () => {
    render(<ControlledDialog reload={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: '営業日の基本配分を変更' })
    const saveButton = within(dialog).getByRole('button', { name: '基本配分を保存' }) as HTMLButtonElement

    expect(saveButton.disabled).toBe(true)
    expect(within(dialog).getByText('最新の配分を確認してから保存してください。')).not.toBeNull()
  })
})

it.each(['day','slot'] as const)('%s の配分でも空欄を保存せず不足欄だけを示す', async (scope) => {
  const save = vi.fn()
  render(<AllocationDialog scope={scope} dateLabel="12月12日" time="12:00" allocation={{ ota: 8, line: 6, walkin: 6 }} totalSeats={20}
    busy={false} error="" canRestore={false} restoreLabel="戻す" onChange={vi.fn()} onClose={vi.fn()} onSave={save} onRestore={vi.fn()} />)
  const input = screen.getByRole('spinbutton', { name: 'LINEで受ける席数' })
  fireEvent.change(input, { target: { value: '' } })
  const button = screen.getByRole('button', { name: scope === 'day' ? 'この日だけ保存' : 'この時間帯だけ保存' }) as HTMLButtonElement
  expect(button.disabled).toBe(false)
  fireEvent.click(button)
  expect(save).not.toHaveBeenCalled()
  expect(input.getAttribute('aria-invalid')).toBe('true')
  await waitFor(() => expect(document.activeElement).toBe(input))
})

it.each([{ ota: -1, line: 6, walkin: 6 },{ ota: 30, line: 6, walkin: 6 },{ ota: 1.5, line: 6, walkin: 6 }])('範囲や合計の不正は空欄不足と分けて保存を止める (%j)', (initial) => {
  const save = vi.fn()
  render(<ControlledDialog initial={initial} onSave={save} />)
  const button = screen.getByRole('button', { name: '基本配分を保存' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  expect(save).not.toHaveBeenCalled()
})

it('空欄の消す前の数を合計に混ぜず、入力済みの席数だけで不足を判定する', () => {
  const onSave = vi.fn()
  const change = vi.fn()
  render(<ControlledDialog onSave={onSave} onChangeSpy={change} />)
  const ota = screen.getByRole('spinbutton', { name: '予約サイト（グルメサイト）' })
  const line = screen.getByRole('spinbutton', { name: 'LINEで受ける席数' })
  fireEvent.change(ota, { target: { value: '' } })
  fireEvent.change(line, { target: { value: '10' } })
  expect(change).toHaveBeenLastCalledWith({ ota: 8, line: 10, walkin: 6 })
  const save = screen.getByRole('button', { name: '基本配分を保存' }) as HTMLButtonElement
  expect(save.disabled).toBe(false)
  fireEvent.click(save)
  expect(onSave).not.toHaveBeenCalled()
  expect(ota.getAttribute('aria-invalid')).toBe('true')
  expect(line.getAttribute('aria-invalid')).not.toBe('true')
  fireEvent.change(ota, { target: { value: '4' } })
  fireEvent.click(save)
  expect(onSave).toHaveBeenCalledTimes(1)
})

it('新しい配分を受け取ったら、入力済みになった欄の古い不足エラーを消す', async () => {
  const props = { scope: 'standard' as const, dateLabel: '12月12日', totalSeats: 20, busy: false, error: '', canRestore: false,
    restoreLabel: '戻す', onChange: vi.fn(), onClose: vi.fn(), onSave: vi.fn(), onRestore: vi.fn() }
  const view = render(<AllocationDialog {...props} allocation={{ ota: 8, line: 6, walkin: 6 }} />)
  const ota = screen.getByRole('spinbutton', { name: '予約サイト（グルメサイト）' }) as HTMLInputElement
  fireEvent.change(ota, { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: '基本配分を保存' }))
  expect(ota.getAttribute('aria-invalid')).toBe('true')
  view.rerender(<AllocationDialog {...props} allocation={{ ota: 5, line: 6, walkin: 6 }} />)
  await waitFor(() => expect(ota.value).toBe('5'))
  expect(ota.getAttribute('aria-invalid')).not.toBe('true')
  expect(screen.queryByText(/保存できません/)).toBeNull()
  expect(screen.queryByText('予約サイト（グルメサイト）を入力してください。')).toBeNull()
})
