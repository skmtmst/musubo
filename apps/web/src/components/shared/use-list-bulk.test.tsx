// @vitest-environment happy-dom
/*
 * 一覧の左はしの四角で選び、まとめて操作する仕組み（2026-12-23 オーナー案）の動き。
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

afterEach(() => cleanup())

type Row = { id: string; name: string; active: boolean }
const ROWS: Row[] = [
  { id: 'a', name: '来店アンケート', active: true },
  { id: 'b', name: '資料請求', active: true },
  { id: 'c', name: '休止の理由', active: false },
]

function Fixture({ canEdit = true, actions, onChanged = () => {} }: { canEdit?: boolean; actions: ListBulkAction<Row>[]; onChanged?: () => void }) {
  const bulk = useListBulk<Row>({ items: ROWS, getId: row => row.id, getName: row => row.name, noun: 'フォーム', accountId: 'acc', canEdit, actions, onChanged })
  return <>
    <table><thead><tr><ListLeadTh selection={bulk.pageSelection} /></tr></thead>
      <tbody>{ROWS.map(row => <tr key={row.id}><ListLeadCell selection={bulk.rowSelection(row)} /><td>{row.name}</td></tr>)}</tbody></table>
    {bulk.bar}
    {bulk.dialog}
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
  })
})
