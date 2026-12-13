// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { CreatePage } from './create-page'
import { notifySaved, clearToastsForTest } from '../shared/toast'

afterEach(() => { cleanup(); clearToastsForTest() })
const guide = '未保存の変更があります・保存はページのいちばん下'

test('入力を変えたときだけ保存場所を案内し、保存成功で消す', () => {
  function Form() {
    const [name, setName] = useState('')
    return <CreatePage title="作る" footerActions={<button onClick={() => notifySaved()}>保存</button>}><input aria-label="名前" value={name} onChange={e => setName(e.target.value)} /></CreatePage>
  }
  render(<Form />)
  expect(screen.queryByRole('status', { name: guide })).toBeNull()
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: '変更' } })
  expect(screen.getByRole('status', { name: guide }).closest('header')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  expect(screen.queryByRole('status', { name: guide })).toBeNull()
})

test('画面側の離脱確認を増やさず、その画面の未保存状態を案内できる', () => {
  const { rerender } = render(<CreatePage title="編集" dirty={false} saveDirty footerActions={<button>保存</button>}>本文</CreatePage>)
  expect(screen.getByRole('status', { name: guide }).closest('header')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(<CreatePage title="編集" dirty={false} saveDirty={false} footerActions={<button>保存</button>}>本文</CreatePage>)
  expect(screen.queryByRole('status', { name: guide })).toBeNull()
})

test('欄ごとに保存する画面では一括保存を案内しない', () => {
  render(<CreatePage title="勤務" dirty saveLocation="sections" footerActions={null}><button>勤務時間を保存</button></CreatePage>)
  expect(screen.getByRole('status', { name: '未保存の変更があります・変更した欄で保存' })).toBeTruthy()
  expect(screen.queryByText('保存はページのいちばん下です。')).toBeNull()
  expect(screen.getAllByRole('button', { name: '勤務時間を保存' })).toHaveLength(1)
})

test('閲覧のみと保存操作のない画面では未保存案内を出さない', () => {
  const { rerender } = render(<CreatePage title="編集" readOnly dirty footerActions={<button>保存</button>}>本文</CreatePage>)
  expect(screen.queryByRole('status', { name: guide })).toBeNull()
  rerender(<CreatePage title="詳細" dirty footerActions={null}>本文</CreatePage>)
  expect(screen.queryByRole('status', { name: guide })).toBeNull()
})
