// @vitest-environment happy-dom
/*
 * 一覧の左はしの四角で選び、まとめて操作する仕組みの動き。
 * 1件ずつの API をくり返し、できなかった分だけが選ばれた状態で残り、やり直せる。
 * 削除は必ず確かめの窓を通る。閲覧のみの人は四角が入らない。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ListLeadCell, ListLeadTh } from './list-lead'
import { useListBulk, type ListBulkAction } from './use-list-bulk'
import { bulkFailureReason } from './bulk-run-dialog'
import { ApiError } from '@/lib/api'
import ToastHost, { clearToastsForTest } from './toast'

afterEach(() => { cleanup(); clearToastsForTest() })

type Row = { id: string; name: string; active: boolean }
const ROWS: Row[] = [
  { id: 'a', name: '来店アンケート', active: true },
  { id: 'b', name: '資料請求', active: true },
  { id: 'c', name: '休止の理由', active: false },
]

function Fixture({ canEdit = true, pending = false, loading = false, busy = false, accountId = 'acc', items = ROWS, resetKey = 'all', selectable, actions, onChanged = () => {} }: { canEdit?: boolean; pending?: boolean; loading?: boolean; busy?: boolean; accountId?: string; items?: Row[]; resetKey?: string; selectable?: (row: Row) => string | null; actions: ListBulkAction<Row>[]; onChanged?: (result: { succeededIds: string[]; failedIds: string[] }) => void }) {
  const bulk = useListBulk<Row>({ items, getId: row => row.id, getName: row => row.name, noun: 'フォーム', accountId, resetKey, canEdit, pending, loading, busy, selectable, actions, onChanged })
  return <>
    <table><thead><tr><ListLeadTh selection={bulk.pageSelection} /></tr></thead>
      <tbody>{items.map(row => <tr key={row.id}><ListLeadCell selection={bulk.rowSelection(row)} /><td>{row.name}</td></tr>)}</tbody></table>
    {bulk.bar}
    {bulk.dialog}
    <ToastHost />
  </>
}

const closeButton = () => screen.getAllByRole('button', { name: '閉じる' }).find(button => button.textContent === '閉じる')!
const pick = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name: `${name}を選ぶ` }))

describe('まとめて操作（useListBulk・BulkRunDialog）', () => {
  it('1件ずつくり返し、失敗だけを理由つきで残して、失敗だけやり直す', async () => {
    let failB = true
    const run = vi.fn(async (row: Row) => { if (row.id === 'b' && failB) throw new Error('ほかの人が先に変えました。読み直してください') })
    const onChanged = vi.fn()
    render(<Fixture onChanged={onChanged} actions={[{ key: 'stop', button: '停止', label: '停止する', applies: row => row.active, skipReason: '止まっている物', run }]} />)
    pick('来店アンケート'); pick('資料請求'); pick('休止の理由')
    expect(screen.getByText('3件を選択中')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    expect(screen.getByText('選んだ 3件のうち、2件を停止する。')).toBeTruthy()
    expect(screen.getByText('1件は対象外です（止まっている物）。')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を停止する' })) })
    await waitFor(() => expect(screen.getByText('1件はできませんでした。')).toBeTruthy())
    expect(run.mock.calls.map(([row]) => row.id)).toEqual(['a', 'b'])
    expect(screen.getByText('ほかの人が先に変えました。読み直してください')).toBeTruthy()
    failB = false
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '失敗した1件をやり直す' })) })
    await waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(run.mock.calls[2][0].id).toBe('b')
    await waitFor(() => expect(screen.getByText('2件を停止しました。')).toBeTruthy())
    expect(onChanged).toHaveBeenCalledTimes(2)
    fireEvent.click(closeButton())
    expect(screen.queryByText(/[1-9][0-9]*件を選択中/)).toBeNull()
  })

  it('閉じると、できなかった分だけが選ばれた状態に戻る', async () => {
    const run = vi.fn(async (row: Row) => { if (row.id === 'b') throw new Error('この操作を行う権限がありません') })
    render(<Fixture actions={[{ key: 'stop', button: '停止', label: '停止する', run }]} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を停止する' })) })
    await waitFor(() => expect(screen.getByText('この操作を行う権限がありません')).toBeTruthy())
    fireEvent.click(closeButton())
    expect((screen.getByRole('checkbox', { name: '資料請求を選ぶ' }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: '来店アンケートを選ぶ' }) as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('1件を選択中')).toBeTruthy()
  })

  it('削除は赤い確かめの窓を通り、押すまで何も消さない', async () => {
    const run = vi.fn(async () => {})
    render(<Fixture actions={[{ key: 'delete', button: '削除', label: '削除する', destructive: true, run }]} />)
    pick('来店アンケート')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    expect(screen.getByText('元に戻せません。')).toBeTruthy()
    expect(run).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1件を削除する' })) })
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
  })

  it('閲覧のみの人は四角が入らず、まとめて操作のバーも出ない', () => {
    render(<Fixture canEdit={false} actions={[{ key: 'delete', button: '削除', label: '削除する', destructive: true, run: async () => {} }]} />)
    const box = screen.getByRole('checkbox', { name: '来店アンケートを選ぶ' }) as HTMLInputElement
    fireEvent.click(box)
    expect(box.checked).toBe(false)
    expect(screen.queryByText(/[1-9][0-9]*件を選択中/)).toBeNull()
  })

  it('失敗の理由は権限・版の守りを日本語にし、機械向けの言葉は出さない', () => {
    expect(bulkFailureReason(new ApiError(403, 'forbidden'), '削除できませんでした')).toBe('この操作を行う権限がありません')
    expect(bulkFailureReason(new ApiError(409, 'conflict'), '削除できませんでした')).toBe('ほかの人が先に変えました。読み直してください')
    expect(bulkFailureReason(new Error('API error: 405'), '削除できませんでした')).toBe('削除できませんでした')
    expect(bulkFailureReason(new ApiError(409, 'この項目は 3 人に値が入っています。削除せず、新しい項目へ移行してください。', 'IN_USE'), '削除できませんでした'))
      .toBe('この項目は 3 人に値が入っています。削除せず、新しい項目へ移行してください。')
    expect(bulkFailureReason(new ApiError(404, 'Not found'), '削除できませんでした')).toBe('すでにありません')
    expect(bulkFailureReason(new ApiError(403, 'この機能を操作する権限がありません'), '削除できませんでした')).toBe('この機能を操作する権限がありません')
  })

  it('絞り込み・検索・ページが変わったら選択を外し、窓も閉じる', async () => {
    const run = vi.fn(async () => {})
    const actions = [{ key: 'delete', button: '削除', label: '削除する', destructive: true, run }]
    const view = render(<Fixture resetKey="folder-a" actions={actions} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    expect(screen.getByText('選んだ 2件のうち、2件を削除する。')).toBeTruthy()
    view.rerender(<Fixture resetKey="folder-b" actions={actions} />)
    expect(screen.queryByText(/を削除する。/)).toBeNull()
    expect(screen.queryByText(/[1-9][0-9]*件を選択中/)).toBeNull()
    expect((screen.getByRole('checkbox', { name: '来店アンケートを選ぶ' }) as HTMLInputElement).checked).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('見えなくなった行は、一括の対象にも確かめの窓の件数と名前にも入らない', async () => {
    const run = vi.fn(async () => {})
    const actions = [{ key: 'delete', button: '削除', label: '削除する', destructive: true, run }]
    const view = render(<Fixture actions={actions} />)
    pick('来店アンケート'); pick('資料請求')
    view.rerender(<Fixture items={[ROWS[0], ROWS[2]]} actions={actions} />)
    expect(screen.getByText('1件を選択中')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    expect(screen.getByText('選んだ 1件のうち、1件を削除する。')).toBeTruthy()
    expect(screen.queryByText('資料請求')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1件を削除する' })) })
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(run.mock.calls.map(([row]) => (row as Row).id)).toEqual(['a'])
  })

  it('権限の無い操作は灰色で押せず、窓を開かない', () => {
    const run = vi.fn(async () => {})
    render(<Fixture actions={[
      { key: 'move', button: 'フォルダへ移す', label: 'フォルダへ移す', run },
      { key: 'delete', button: '削除', label: '削除する', destructive: true, lockedReason: 'この操作はオーナーか管理者だけができます。', run },
    ]} />)
    pick('来店アンケート')
    const remove = screen.getByRole('button', { name: '削除' })
    expect(remove.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(remove)
    expect(screen.queryByText('元に戻せません。')).toBeNull()
    expect(screen.getByRole('button', { name: 'フォルダへ移す' }).getAttribute('aria-disabled')).not.toBe('true')
  })

  it('途中で権限を失ったら、開いている窓を閉じて選択を外す', () => {
    const run = vi.fn(async () => {})
    const actions = [{ key: 'delete', button: '削除', label: '削除する', destructive: true, run }]
    const view = render(<Fixture actions={actions} />)
    pick('来店アンケート')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    expect(screen.getByText('元に戻せません。')).toBeTruthy()
    view.rerender(<Fixture canEdit={false} actions={actions} />)
    expect(screen.queryByText('元に戻せません。')).toBeNull()
    view.rerender(<Fixture actions={actions} />)
    expect((screen.getByRole('checkbox', { name: '来店アンケートを選ぶ' }) as HTMLInputElement).checked).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('権限の確認中は鍵も「閲覧のみ」も出さず、押せないだけ', () => {
    const { container } = render(<Fixture canEdit={false} pending actions={[{ key: 'delete', button: '削除', label: '削除する', destructive: true, run: async () => {} }]} />)
    const box = screen.getByRole('checkbox', { name: '来店アンケートを選ぶ' }) as HTMLInputElement
    expect(box.disabled).toBe(true)
    expect(container.querySelector('[data-permission-locked]')).toBeNull()
    expect(screen.queryByText(/閲覧のみ/)).toBeNull()
    fireEvent.click(box)
    expect(box.checked).toBe(false)
  })

  it('開いている窓の操作が途中で権限なしになったら閉じ、権限が戻っても勝手に開き直さない', () => {
    const run = vi.fn(async () => {})
    const actions = (lockedReason: string | null) => [{ key: 'delete', button: '削除', label: '削除する', destructive: true, lockedReason, run }]
    const view = render(<Fixture actions={actions(null)} />)
    pick('来店アンケート')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    expect(screen.getByText('元に戻せません。')).toBeTruthy()
    view.rerender(<Fixture actions={actions('この操作はオーナーか管理者だけができます。')} />)
    expect(screen.queryByText('元に戻せません。')).toBeNull()
    view.rerender(<Fixture actions={actions(null)} />)
    expect(screen.queryByText('元に戻せません。')).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })
})

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
const DELETE = (run: ListBulkAction<Row>['run']): ListBulkAction<Row>[] => [{ key: 'delete', button: '削除', label: '削除する', destructive: true, run }]

describe('独立レビューの再現と、対象・世代の守り', () => {
  it('確認窓を開いた後に一覧から消えた行は送らず、減った内容で確かめ直してもらう', async () => {
    const run = vi.fn(async () => {})
    const actions = DELETE(run)
    const view = render(<Fixture actions={actions} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    expect(screen.getByText('選んだ 2件のうち、2件を削除する。')).toBeTruthy()
    view.rerender(<Fixture items={[ROWS[0], ROWS[2]]} actions={actions} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を削除する' })) })
    expect(run).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('一覧が変わりました')
    expect(screen.getByText('選んだ 1件のうち、1件を削除する。')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1件を削除する' })) })
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(run.mock.calls.map(([row]) => (row as Row).id)).toEqual(['a'])
  })

  it('一覧から消えた行が戻っても選択が復活しない', () => {
    const actions = DELETE(async () => {})
    const view = render(<Fixture actions={actions} />)
    pick('資料請求')
    view.rerender(<Fixture items={[ROWS[0], ROWS[2]]} actions={actions} />)
    view.rerender(<Fixture actions={actions} />)
    expect((screen.getByRole('checkbox', { name: '資料請求を選ぶ' }) as HTMLInputElement).checked).toBe(false)
    expect(screen.queryByText(/[1-9][0-9]*件を選択中/)).toBeNull()
  })

  it('失敗した行が読み直しで消えた場合は再試行で送らず「一覧にありません」と出す', async () => {
    const run = vi.fn(async (row: Row) => { if (row.id === 'b') throw new Error('削除できませんでした') })
    const actions = DELETE(run)
    const view = render(<Fixture actions={actions} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を削除する' })) })
    await waitFor(() => expect(screen.getByText('1件はできませんでした。')).toBeTruthy())
    view.rerender(<Fixture items={[ROWS[0], ROWS[2]]} actions={actions} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '失敗した1件をやり直す' })) })
    expect(run.mock.calls.map(([row]) => row.id)).toEqual(['a', 'b'])
    expect(screen.getByText('一覧にありません')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /をやり直す$/ })).toBeNull()
  })

  it('失敗した行の版が新しくなったら、再試行で最新の行を送る', async () => {
    let fail = true
    const run = vi.fn(async (row: Row) => { if (row.id === 'b' && fail) throw new Error('削除できませんでした') })
    const actions = DELETE(run)
    const view = render(<Fixture actions={actions} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を削除する' })) })
    await waitFor(() => expect(screen.getByText('1件はできませんでした。')).toBeTruthy())
    fail = false
    view.rerender(<Fixture items={[ROWS[0], { ...ROWS[1], name: '資料請求（更新済み）' }, ROWS[2]]} actions={actions} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '失敗した1件をやり直す' })) })
    await waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(run.mock.calls[2][0].name).toBe('資料請求（更新済み）')
  })

  it('影響の取得と更新の間に店が変わったら次の更新を始めず、終わった件数を伝え、前の店の一覧は読み直さない', async () => {
    const impact = deferred()
    const update = vi.fn(async () => {})
    const onChanged = vi.fn()
    const actions: ListBulkAction<Row>[] = [{ key: 'stop', button: '停止', label: '停止する', run: async (row, context) => { if (row.id === 'b') await impact.promise; context.ensureCurrent(); await update(row) } }]
    const view = render(<Fixture actions={actions} onChanged={onChanged} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を停止する' })) })
    expect(update).toHaveBeenCalledTimes(1)
    view.rerender(<Fixture accountId="acc-2" actions={actions} onChanged={onChanged} />)
    await act(async () => { impact.resolve(); await impact.promise })
    expect(update).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByText('1件は終わりました。残り1件はしていません。一覧を読み直します。')).toBeTruthy())
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('影響の取得と更新の間に店を替えて元の店へ戻っても、次の更新を始めない', async () => {
    const impact = deferred()
    const update = vi.fn(async () => {})
    const actions: ListBulkAction<Row>[] = [{ key: 'stop', button: '停止', label: '停止する', run: async (row, context) => { if (row.id === 'b') await impact.promise; context.ensureCurrent(); await update(row) } }]
    const view = render(<Fixture actions={actions} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を停止する' })) })
    expect(update).toHaveBeenCalledTimes(1)
    view.rerender(<Fixture accountId="acc-2" actions={actions} />)
    view.rerender(<Fixture accountId="acc" actions={actions} />)
    await act(async () => { impact.resolve(); await impact.promise })
    expect(update).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByText('1件は終わりました。残り1件はしていません。一覧を読み直します。')).toBeTruthy())
    expect(screen.queryByText(/2件を停止しました|すべて終わりました/)).toBeNull()
  })

  it('同じ条件のまま読み直して、まだ送っていない行が一覧から消えたら、その行へは送らず「一覧にありません」と出す', async () => {
    const gate = deferred()
    const run = vi.fn(async (row: Row) => { if (row.id === 'a') await gate.promise })
    const onChanged = vi.fn()
    const actions: ListBulkAction<Row>[] = [{ key: 'stop', button: '停止', label: '停止する', run }]
    const view = render(<Fixture actions={actions} onChanged={onChanged} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を停止する' })) })
    view.rerender(<Fixture actions={actions} onChanged={onChanged} items={[ROWS[0], ROWS[2]]} />)
    await act(async () => { gate.resolve(); await gate.promise })
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(run.mock.calls.map(([row]) => row.id)).toEqual(['a'])
    expect(screen.getByText(/一覧にありません/)).toBeTruthy()
    expect(onChanged).toHaveBeenCalledWith({ succeededIds: ['a'], failedIds: [] })
  })

  it('影響を確かめる間に消えた行は、画面が失敗に包んで投げても、やり直しに出さず「一覧にありません」と出す', async () => {
    const gate = deferred()
    const onChanged = vi.fn()
    const actions = DELETE(async (_row, context) => { await gate.promise; try { context.ensureCurrent() } catch { throw new Error('削除できませんでした') } })
    const view = render(<Fixture actions={actions} onChanged={onChanged} />)
    pick('資料請求'); fireEvent.click(screen.getByRole('button', { name: '削除' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1件を削除する' })) })
    view.rerender(<Fixture actions={actions} onChanged={onChanged} items={[ROWS[0], ROWS[2]]} />)
    await act(async () => { gate.resolve(); await gate.promise })
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(screen.getByText(/一覧にありません/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /をやり直す$/ })).toBeNull()
    expect(onChanged).toHaveBeenCalledWith({ succeededIds: [], failedIds: [] })
  })

  it('自分の操作で済んだ行が一覧から消えていっても、残りの行は止まらずに送る', async () => {
    const gate = deferred()
    const run = vi.fn(async (row: Row) => { if (row.id === 'a') await gate.promise })
    const onChanged = vi.fn()
    const actions: ListBulkAction<Row>[] = DELETE(run)
    const view = render(<Fixture actions={actions} onChanged={onChanged} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を削除する' })) })
    view.rerender(<Fixture actions={actions} onChanged={onChanged} items={[ROWS[1], ROWS[2]]} />)
    await act(async () => { gate.resolve(); await gate.promise })
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(run.mock.calls.map(([row]) => row.id)).toEqual(['a', 'b'])
    expect(onChanged).toHaveBeenCalledWith({ succeededIds: ['a', 'b'], failedIds: [] })
  })

  it('実行ボタンを続けて押しても、1件ずつ1回しか送らない', async () => {
    const gate = deferred()
    const run = vi.fn(async () => { await gate.promise })
    render(<Fixture actions={DELETE(run)} />)
    pick('来店アンケート')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    const go = screen.getByRole('button', { name: '1件を削除する' })
    await act(async () => { fireEvent.click(go); fireEvent.click(go) })
    await act(async () => { gate.resolve(); await gate.promise })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('一覧の保存中は、帯のボタンも窓の実行も押せない', async () => {
    const run = vi.fn(async () => {})
    const actions = DELETE(run)
    const view = render(<Fixture actions={actions} />)
    pick('来店アンケート')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    view.rerender(<Fixture busy actions={actions} />)
    const go = screen.getByRole('button', { name: '1件を削除する' }) as HTMLButtonElement
    await act(async () => { fireEvent.click(go) })
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    const bar = screen.getByRole('button', { name: '削除' })
    fireEvent.click(bar)
    expect(screen.queryByText('元に戻せません。')).toBeNull()
  })

  it('見出しの四角は選べる行だけを選び、選べない行は件数にも入らない', () => {
    render(<Fixture selectable={row => row.id === 'b' ? '共通項目は選べません' : null} actions={DELETE(async () => {})} />)
    fireEvent.click(screen.getByRole('checkbox', { name: '表示中のフォームをすべて選ぶ' }))
    expect(screen.getByText('2件を選択中')).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: '資料請求を選ぶ' }) as HTMLInputElement).checked).toBe(false)
  })

  it('読み込み中は前の条件の行を選べない', () => {
    render(<Fixture loading actions={DELETE(async () => {})} />)
    const box = screen.getByRole('checkbox', { name: '来店アンケートを選ぶ' }) as HTMLInputElement
    expect(box.disabled).toBe(true)
    fireEvent.click(box)
    expect(screen.queryByText(/[1-9][0-9]*件を選択中/)).toBeNull()
  })
})

describe('再レビュー独立再現', () => {
  it('実行途中の読み直しで消えた二件目に送らない', async () => {
    const gate = deferred()
    const run = vi.fn(async (row: Row) => { if (row.id === 'a') await gate.promise })
    const actions = DELETE(run)
    const view = render(<Fixture actions={actions} />)
    pick('来店アンケート'); pick('資料請求')
    fireEvent.click(screen.getByRole('button', { name: '削除' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2件を削除する' })) })
    view.rerender(<Fixture items={[ROWS[0], ROWS[2]]} actions={actions} />)
    await act(async () => { gate.resolve(); await gate.promise })
    expect(run.mock.calls.map(([row]) => row.id)).toEqual(['a'])
  })
  it('同じ一覧の影響取得中に対象が消えたら更新を送らない', async () => {
    const gate = deferred()
    const update = vi.fn()
    const actions = DELETE(async (row, context) => { await gate.promise; context.ensureCurrent(); update(row.id) })
    const view = render(<Fixture actions={actions} />)
    pick('資料請求'); fireEvent.click(screen.getByRole('button', { name: '削除' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1件を削除する' })) })
    view.rerender(<Fixture items={[ROWS[0], ROWS[2]]} actions={actions} />)
    await act(async () => { gate.resolve(); await gate.promise })
    expect(update).not.toHaveBeenCalled()
  })
  it('最後の返事が別の店で失敗してもその店の選択に混ぜない', async () => {
    const gate = deferred()
    const actions = DELETE(async () => { await gate.promise; throw new Error('失敗') })
    const view = render(<Fixture actions={actions} />)
    pick('資料請求'); fireEvent.click(screen.getByRole('button', { name: '削除' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1件を削除する' })) })
    view.rerender(<Fixture accountId="different" actions={actions} />)
    pick('来店アンケート')
    await act(async () => { gate.resolve(); await gate.promise })
    expect((screen.getByRole('checkbox', { name: '来店アンケートを選ぶ' }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: '資料請求を選ぶ' }) as HTMLInputElement).checked).toBe(false)
  })
  it('最後の成功応答が店の切替後に着いても新しい店の選択を消さない', async () => {
    const gate = deferred()
    const actions = DELETE(async () => { await gate.promise })
    const view = render(<Fixture actions={actions} />)
    pick('資料請求'); fireEvent.click(screen.getByRole('button', { name: '削除' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1件を削除する' })) })
    view.rerender(<Fixture accountId="different" actions={actions} />)
    pick('来店アンケート')
    await act(async () => { gate.resolve(); await gate.promise })
    expect((screen.getByRole('checkbox', { name: '来店アンケートを選ぶ' }) as HTMLInputElement).checked).toBe(true)
  })
})

it('失敗後の読み込み中は再試行を保留し、読み込み後に正しくやり直せる', async () => {
  let fail = true
  const run = vi.fn(async (row: Row) => { if (fail) throw new Error('通信失敗') })
  const actions = DELETE(run)
  const view = render(<Fixture actions={actions} />)
  pick('資料請求'); fireEvent.click(screen.getByRole('button', { name: '削除' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1件を削除する' })) })
  view.rerender(<Fixture loading actions={actions} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '失敗した1件をやり直す' })) })
  fail = false
  view.rerender(<Fixture actions={actions} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '失敗した1件をやり直す' })) })
  expect(run.mock.calls.map(([row]) => row.id)).toEqual(['b', 'b'])
})
