import { ApiError } from '@/lib/api'
// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Folder } from '@line-crm/shared'
const net = vi.hoisted(() => ({ move: vi.fn(), reload: vi.fn(), toast: vi.fn() }))
vi.mock('./toast', () => ({ notifyToast: net.toast }))
vi.mock('./entity-picker', () => ({ EntityPickerDialog: (props: { onConfirm: (id: string) => void; onCancel: () => void; error: string; busy: boolean }) => <div role="dialog">
  <button disabled={props.busy} onClick={() => props.onConfirm('folder')}>分類へ確定</button>
  <button disabled={props.busy} onClick={() => props.onConfirm('__unfiled__')}>未分類へ確定</button>
  <button onClick={props.onCancel}>キャンセル</button><span>{props.error}</span>
</div> }))
import { useFolderMove } from './use-folder-move'

const items = [{ id: 'one', name: '一件目' }, { id: 'two', name: '二件目' }]
let renders = 0
function Harness({ accountId = 'a', canEdit = true, pending = false, loading = false, freshItems = false, rows = items, resetKey = 'all' }: { accountId?: string; canEdit?: boolean; pending?: boolean; loading?: boolean; freshItems?: boolean; rows?: typeof items; resetKey?: string }) {
  renders += 1
  if (renders > 30) throw new Error('同じ選択内容で再描画を繰り返しています')
  const move = useFolderMove({ accountId, canEdit, pending, loading, items: freshItems ? [...rows] : rows, folders: [] as Folder[], resetKey, move: net.move, onChanged: net.reload })
  return <>{move.pageCheckbox}{rows.map((item) => <div key={item.id}>{move.checkbox(item)}<span data-lead={item.id} data-reason={move.leadSelection(item).unavailableReason ?? ''} data-disabled={String(Boolean(move.leadSelection(item).disabled))} /><button onClick={() => move.open(item)}>移す:{item.id}</button></div>)}{move.overlays}</>
}
beforeEach(() => { renders = 0; net.move.mockReset().mockResolvedValue(undefined); net.reload.mockReset(); net.toast.mockReset() })
afterEach(cleanup)

it('一覧が毎回新しい配列でも、同じ選択内容の更新は再描画を繰り返さない', () => {
  render(<Harness freshItems />)
  expect(renders).toBeLessThan(5)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  expect(screen.getByRole('button', { name: 'フォルダへ移す' })).toBeTruthy()
  expect(renders).toBeLessThan(8)
})

it('行の移動は確定まで送らず、キャンセルは入力を変えず未分類はnullを送る', async () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('移す:one'))
  expect(net.move).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('キャンセル'))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByText('移す:one'))
  fireEvent.click(screen.getByText('未分類へ確定'))
  await waitFor(() => expect(net.move).toHaveBeenCalledWith(items[0], null))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('一覧を読み込んでいる間は確定しても送らず、読み終わってからなら送る', async () => {
  const view = render(<Harness />)
  fireEvent.click(screen.getByText('移す:one'))
  view.rerender(<Harness loading />)
  await act(async () => { fireEvent.click(screen.getByText('分類へ確定')) })
  expect(net.move).not.toHaveBeenCalled()
  view.rerender(<Harness />)
  await act(async () => { fireEvent.click(screen.getByText('分類へ確定')) })
  await waitFor(() => expect(net.move).toHaveBeenCalledWith(items[0], 'folder'))
})

it('まとめ移動は失敗した行だけを再送し、二重確定を止める', async () => {
  net.move.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  fireEvent.click(screen.getByText('分類へ確定'))
  await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('1件を移せませんでした'))
  expect(net.move).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText('分類へ確定'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(net.move.mock.calls.map(([item]) => item.id)).toEqual(['one', 'two', 'two'])
})

it('アカウント切り替え後は古い処理で次の行を動かさず、前の店の一覧も読み直さない。終わった件数だけは知らせる', async () => {
  let finish!: () => void
  net.move.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  const view = render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  fireEvent.click(screen.getByText('分類へ確定'))
  view.rerender(<Harness accountId="b" />)
  await act(async () => { finish() })
  expect(net.move).toHaveBeenCalledTimes(1)
  expect(net.reload).not.toHaveBeenCalled()
  expect(net.toast).toHaveBeenCalledExactlyOnceWith('1件は終わりました。残り1件はしていません。一覧を読み直します。', { tone: 'info' })
})

it('まとめ移動の途中で店を替えて元の店へ戻っても、残りの行は動かさない', async () => {
  let finish!: () => void
  net.move.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  const view = render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  fireEvent.click(screen.getByText('分類へ確定'))
  view.rerender(<Harness accountId="b" />)
  view.rerender(<Harness accountId="a" />)
  await act(async () => { finish() })
  expect(net.move).toHaveBeenCalledTimes(1)
  expect(net.toast).toHaveBeenCalledExactlyOnceWith('1件は終わりました。残り1件はしていません。一覧を読み直します。', { tone: 'info' })
})

it('閲覧のみでは選択の操作を描かず、行からの移動も送らない', () => {
  render(<Harness canEdit={false} />)
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  expect(screen.queryByRole('button', { name: 'フォルダへ移す' })).toBeNull()
  fireEvent.click(screen.getByText('移す:one'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(net.move).not.toHaveBeenCalled()
})


it('409でも成功した行を残し、失敗した行だけを明示して再送する', async () => {
  net.move.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ApiError(409, 'D1_ERROR SELECT secret FROM tenant')).mockResolvedValue(undefined)
  render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  fireEvent.click(screen.getByText('分類へ確定'))
  await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('別の人が先に変更しました。一覧を読み直してください。'))
  expect(screen.getByRole('dialog').textContent).not.toMatch(/D1_ERROR|SELECT|secret/)
  expect(net.move.mock.calls.map(([item]) => item.id)).toEqual(['one', 'two'])
  fireEvent.click(screen.getByText('分類へ確定'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(net.move.mock.calls.map(([item]) => item.id)).toEqual(['one', 'two', 'two'])
})

it('窓を開いた後に一覧から消えた行には送らず、減った内容で確かめ直してもらう', async () => {
  const view = render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  view.rerender(<Harness rows={[items[0]]} />)
  fireEvent.click(screen.getByText('分類へ確定'))
  expect(net.move).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog').textContent).toContain('一覧が変わりました')
  fireEvent.click(screen.getByText('分類へ確定'))
  await waitFor(() => expect(net.move).toHaveBeenCalledTimes(1))
  expect(net.move.mock.calls.map(([item]) => item.id)).toEqual(['one'])
})

it('同じ条件のまま読み直して、まだ移していない行が一覧から消えたら送らず、「一覧にありません」と伝える', async () => {
  let release!: () => void
  net.move.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  const view = render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  fireEvent.click(screen.getByText('分類へ確定'))
  view.rerender(<Harness rows={[items[0]]} />)
  await act(async () => { release() })
  await waitFor(() => expect(net.reload).toHaveBeenCalled())
  expect(net.move.mock.calls.map(([item]) => item.id)).toEqual(['one'])
  expect(net.toast).toHaveBeenCalledWith('1件は一覧にありません（送っていません）。', { tone: 'info' })
})

it('自分で移した行が一覧から消えていっても、残りの行は止まらずに移す', async () => {
  let release!: () => void
  net.move.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  const view = render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  fireEvent.click(screen.getByText('分類へ確定'))
  view.rerender(<Harness rows={[items[1]]} />)
  await act(async () => { release() })
  await waitFor(() => expect(net.reload).toHaveBeenCalled())
  expect(net.move.mock.calls.map(([item]) => item.id)).toEqual(['one', 'two'])
})

it('絞り込み・検索・ページが変わったら、選択と開いている窓を外す', () => {
  const view = render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  view.rerender(<Harness resetKey="q=別" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect((screen.getByLabelText('一件目を選ぶ') as HTMLInputElement).checked).toBe(false)
  expect(net.move).not.toHaveBeenCalled()
})

it('権限の確認中は「閲覧のみ」の理由を出さず、押せないだけ', () => {
  render(<Harness canEdit={false} pending />)
  const lead = document.querySelector('[data-lead="one"]')!
  expect(lead.getAttribute('data-reason')).toBe('')
  expect(lead.getAttribute('data-disabled')).toBe('true')
})

it('読み直しで消えた二件目は移動しない', async () => {
  let finish!: () => void
  net.move.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const view = render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  fireEvent.click(screen.getByText('分類へ確定'))
  view.rerender(<Harness rows={[items[0]]} />)
  await act(async () => { finish() })
  expect(net.move.mock.calls.map(([item]) => item.id)).toEqual(['one'])
})
it('permission未指定でも実行中の権限喪失後は次の行を送らない', async () => {
  let finish!: () => void
  net.move.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const view = render(<Harness />)
  fireEvent.click(screen.getByLabelText('このページを全部選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: 'フォルダへ移す' }))
  fireEvent.click(screen.getByText('分類へ確定'))
  view.rerender(<Harness canEdit={false} />)
  await act(async () => { finish() })
  expect(net.move.mock.calls.map(([item]) => item.id)).toEqual(['one'])
})
