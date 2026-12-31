// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { AutoFormLeaveGuard } from './form-leave-guard'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { notifySaved, clearToastsForTest } from './toast'
afterEach(() => { cleanup(); clearToastsForTest() })
test('作成の型は入力を守り、保存できた値からは離れられる', () => {
  const cancel = vi.fn()
  function Form() {
    const [name, setName] = useState('')
    return <div data-page-template="create"><AutoFormLeaveGuard /><input aria-label="名前" value={name} onChange={(event) => setName(event.target.value)} /><button onClick={() => notifySaved()}>保存する</button><button onClick={cancel}>キャンセル</button></div>
  }
  render(<Form />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '編集中' } })
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(cancel).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('編集中')
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(cancel).toHaveBeenCalledTimes(1)
})

test('作成画面のキャンセルは別の作りかけも知らせる', () => {
  const cancel = vi.fn()
  function Child() {
    const guard = useUnsavedGuard({ dirty: true, subject: '作りかけのフォルダ' })
    return <UnsavedLeaveDialog open={guard.leaveTarget !== null} subject="作りかけのフォルダ" onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} />
  }
  function Form() {
    const [name, setName] = useState('')
    return <><div data-page-template="create"><AutoFormLeaveGuard /><input aria-label="名前" value={name} onChange={event => setName(event.target.value)} /><button onClick={cancel}>キャンセル</button></div><Child /></>
  }
  render(<Form />)
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: '編集中' } })
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  const message = screen.getByRole('dialog', { name: '保存していない変更があります' }).textContent
  expect(message).toContain('作りかけのフォルダ')
  expect(message).toContain('ほかの未保存の入力')
  expect(cancel).not.toHaveBeenCalled()
})

test('画面の入力が未変更でも子の作りかけを確認してからキャンセルする', () => {
  const cancel = vi.fn()
  function Child() {
    const guard = useUnsavedGuard({ dirty: true, subject: '作りかけのフォルダ' })
    return <UnsavedLeaveDialog open={guard.leaveTarget !== null} subject="作りかけのフォルダ" onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} />
  }
  render(<><div data-page-template="create"><AutoFormLeaveGuard /><input aria-label="名前" /><button onClick={cancel}>キャンセル</button></div><Child /></>)
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(screen.getByRole('dialog', { name: '保存していない変更があります' }).textContent).toContain('作りかけのフォルダ')
  expect(cancel).not.toHaveBeenCalled()
})

test('ポータルで開く選択肢を選んだ後のフッターの一覧へ戻る・やめるでも離脱を確認する', async () => {
  const leave = vi.fn()
  function Form() {
    const [folder, setFolder] = useState('未分類')
    const [open, setOpen] = useState(false)
    return (
      <>
        <div data-page-template="create">
          <AutoFormLeaveGuard />
          <div data-template-region="content">
            <button type="button" aria-haspopup="listbox" aria-label="フォルダ" onClick={() => setOpen(true)}>{folder}</button>
          </div>
          <div data-template-region="footer">
            <button type="button" onClick={leave}>一覧へ戻る</button>
          </div>
        </div>
        {open ? <div role="listbox"><button type="button" role="option" aria-selected={false} onClick={() => { setFolder('案内用'); setOpen(false) }}>案内用</button></div> : null}
      </>
    )
  }
  render(<Form />)
  fireEvent.click(screen.getByRole('button', { name: 'フォルダ' }))
  fireEvent.click(screen.getByRole('option', { name: '案内用' }))
  await new Promise((resolve) => setTimeout(resolve, 10))
  fireEvent.click(screen.getByRole('button', { name: '一覧へ戻る' }))
  expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
  expect(leave).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '保存せずに移る' }))
  expect(leave).toHaveBeenCalledTimes(1)
})

test('本文内の切り替え選択は未保存として扱い、ページ上部のタブ切替では誤検知しない', async () => {
  const leave = vi.fn()
  function Form() {
    const [pageTab, setPageTab] = useState('a')
    const [choice, setChoice] = useState('one')
    return (
      <div data-page-template="create">
        <AutoFormLeaveGuard />
        <div data-template-region="tabs">
          <button type="button" role="tab" aria-selected={pageTab === 'a'} onClick={() => setPageTab('a')}>基本</button>
          <button type="button" role="tab" aria-selected={pageTab === 'b'} onClick={() => setPageTab('b')}>詳細</button>
        </div>
        <div data-template-region="content">
          <button type="button" role="tab" aria-selected={choice === 'one'} onClick={() => setChoice('one')}>1回</button>
          <button type="button" role="tab" aria-selected={choice === 'many'} onClick={() => setChoice('many')}>複数回</button>
        </div>
        <div data-template-region="footer">
          <button type="button" onClick={leave}>やめる</button>
        </div>
      </div>
    )
  }
  render(<Form />)
  fireEvent.click(screen.getByRole('tab', { name: '詳細' }))
  await new Promise((resolve) => setTimeout(resolve, 10))
  fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
  expect(leave).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('tab', { name: '複数回' }))
  await new Promise((resolve) => setTimeout(resolve, 10))
  fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
  expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
  expect(leave).toHaveBeenCalledTimes(1)
})

test('本文内の「追加」ボタン押下後に別の保存通知が出ても未保存の入力は保存済みとみなさない', () => {
  const leave = vi.fn()
  function Form() {
    const [name, setName] = useState('')
    return (
      <div data-page-template="create">
        <AutoFormLeaveGuard />
        <div data-template-region="content">
          <input aria-label="名前" value={name} onChange={(event) => setName(event.target.value)} />
          <button type="button" onClick={() => notifySaved()}>項目を追加</button>
        </div>
        <div data-template-region="footer">
          <button type="button" onClick={leave}>キャンセル</button>
        </div>
      </div>
    )
  }
  render(<Form />)
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: '未保存の名前' } })
  fireEvent.click(screen.getByRole('button', { name: '項目を追加' }))
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
  expect(leave).not.toHaveBeenCalled()
})

test('本文内のその場で開く小欄のキャンセル（data-overlay-close="false"）はページ離脱の確認を出さずに小欄だけを閉じる', () => {
  const leave = vi.fn()
  const closeInline = vi.fn()
  function Form() {
    const [name, setName] = useState('')
    return (
      <div data-page-template="create">
        <AutoFormLeaveGuard />
        <div data-template-region="content">
          <input aria-label="名前" value={name} onChange={(event) => setName(event.target.value)} />
          <button type="button" data-overlay-close="false" onClick={closeInline}>キャンセル</button>
        </div>
        <div data-template-region="footer">
          <button type="button" onClick={leave}>キャンセル</button>
        </div>
      </div>
    )
  }
  render(<Form />)
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: '未保存の名前' } })
  const cancels = screen.getAllByRole('button', { name: 'キャンセル' })
  fireEvent.click(cancels[0])
  expect(closeInline).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
  fireEvent.click(cancels[1])
  expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
  expect(leave).not.toHaveBeenCalled()
})
