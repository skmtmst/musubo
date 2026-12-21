// @vitest-environment happy-dom
import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Dialog from './dialog'
import { TextField } from './text-field'
afterEach(cleanup)
it('サーバーの窓の内容を保ち、利用できる最初の入力欄は打った後も同じDOMで値を保つ', () => {
  function Input() {
    const [value, setValue] = useState('')
    return <TextField aria-label="見出し" value={value} onChange={event => setValue(event.target.value)} />
  }
  const view = <Dialog open title="編集" onCancel={() => {}}><Input /></Dialog>
  expect(renderToStaticMarkup(view)).toContain('aria-label="見出し"')
  render(view)
  const input = screen.getByRole('textbox', { name: '見出し' }) as HTMLInputElement
  fireEvent.change(input, { target: { value: '最初に入れた見出し' } })
  expect(screen.getByRole('textbox', { name: '見出し' })).toBe(input)
  expect(input.value).toBe('最初に入れた見出し')
})

it('保存しない操作見本だけは入力後も閉じられ、通常の編集窓は破棄確認を保つ', async () => {
  const onCancel = vi.fn()
  const view = render(<Dialog open title="操作見本" preview onCancel={onCancel}><input aria-label="見本の入力" /></Dialog>)
  fireEvent.change(screen.getByRole('textbox', { name: '見本の入力' }), { target: { value: 'お試し' } })
  await new Promise(resolve => setTimeout(resolve, 10))
  fireEvent.click(screen.getAllByRole('button', { name: '閉じる', exact: true })[0])
  expect(onCancel).toHaveBeenCalledTimes(1)
  view.unmount(); onCancel.mockClear()
  render(<Dialog open title="編集" onCancel={onCancel}><input aria-label="保存する入力" /></Dialog>)
  fireEvent.change(screen.getByRole('textbox', { name: '保存する入力' }), { target: { value: '書きかけ' } })
  await new Promise(resolve => setTimeout(resolve, 10))
  fireEvent.click(screen.getAllByRole('button', { name: '閉じる', exact: true })[0])
  expect(onCancel).not.toHaveBeenCalled()
  expect(await screen.findByRole('dialog', { name: /入力|変更|保存/ })).toBeTruthy()
})
