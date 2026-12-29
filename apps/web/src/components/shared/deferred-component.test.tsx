// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Component, useState, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import deferredComponent from './deferred-component'

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? null : this.props.children }
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const gate = <T,>() => {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it('読み込み中も入力でき、完了時は最新の値だけを表示する', async () => {
  const asset = gate<{ default: (props: { name: string }) => React.ReactNode }>()
  const View = deferredComponent(() => asset.promise)
  function Form() { const [name, setName] = useState(''); return <><input aria-label="名前" value={name} onChange={event => setName(event.target.value)} /><View name={name} /></> }
  render(<Form />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '途中の入力' } })
  expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('途中の入力')
  await act(async () => asset.resolve({ default: ({ name }) => <p>{name}</p> }))
  expect(screen.getByText('途中の入力')).toBeTruthy()
})

it('閉じた後に読み込めても出さず、再表示ではコードだけを再利用する', async () => {
  const asset = gate<(props: { name: string }) => React.ReactNode>()
  const load = vi.fn(() => asset.promise)
  const View = deferredComponent(load)
  const { unmount } = render(<View name="前の店" />)
  unmount()
  await act(async () => asset.resolve(({ name }) => <p>{name}</p>))
  expect(screen.queryByText('前の店')).toBeNull()
  render(<View name="今の店" />)
  expect(screen.getByText('今の店')).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(1)
})

it('同時に出す時も同じコードの読み込みを共有し、両方に表示する', async () => {
  const asset = gate<(props: { name: string }) => ReactNode>()
  const load = vi.fn(() => asset.promise)
  const View = deferredComponent(load)
  render(<><View name="先" /><View name="後" /></>)
  await act(async () => asset.resolve(({ name }) => <p>{name}</p>))
  expect(screen.getByText('先')).toBeTruthy()
  expect(screen.getByText('後')).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(1)
})

it('失敗は境界で止めて入力を守り、再表示では読み込みを再試行する', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const asset = gate<() => React.ReactNode>()
  const load = vi.fn().mockImplementationOnce(() => asset.promise).mockResolvedValue(() => <p>読めた</p>)
  const View = deferredComponent(load)
  const { unmount } = render(<><input aria-label="名前" defaultValue="消さない" /><Boundary><View /></Boundary></>)
  await act(async () => asset.reject(new Error('読めない')))
  expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('消さない')
  unmount()
  render(<View />)
  expect(await screen.findByText('読めた')).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(2)
})
