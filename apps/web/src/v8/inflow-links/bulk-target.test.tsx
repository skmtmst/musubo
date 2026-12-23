// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { EntryRoute } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import BulkRoutesDialogView from './bulk-dialog'
import { useBulkRunner } from '@/components/shared/bulk-runner'

/* 窓は一覧の側の実行の仕組みを受け取る。試験では今見えていて選ばれている経路（live）から作る。 */
function BulkRoutesDialog({ live, allowed = true, loading = false, ...props }: Omit<React.ComponentProps<typeof BulkRoutesDialogView>, 'runner'> & { live: EntryRoute[]; allowed?: boolean; loading?: boolean }) {
  const runner = useBulkRunner<EntryRoute>({ getId: route => route.id, live, scope: 'all', allowed, loading })
  return <BulkRoutesDialogView {...props} runner={runner} />
}
const calls = vi.hoisted(() => ({ update: vi.fn() }))
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, entryRoutes: { ...actual.api.entryRoutes, update: calls.update } } } })

afterEach(() => { cleanup(); calls.update.mockReset() })

it('一括操作の受付先アカウントは推測せず環境とともに示す', () => {
  render(<BulkRoutesDialog targets={[{ id: 'route-1', name: '人工経路', isActive: true } as EntryRoute]} live={[{ id: 'route-1', name: '人工経路', isActive: true } as EntryRoute]} genreOptions={[]} initialAction="pause" onApplied={vi.fn()} onClose={vi.fn()} />)
  const dialog = screen.getByRole('dialog', { name: '流入経路をまとめて操作' })
  expect(within(dialog).getByText('受付先アカウント')).toBeTruthy()
  expect(within(dialog).getByText('受付先の全アカウントは確認できません。')).toBeTruthy()
  expect(within(dialog).getByText('不明')).toBeTruthy()
  expect(within(dialog).getByText('環境')).toBeTruthy()
  expect(within(dialog).getByText('人工経路')).toBeTruthy()
})

it('一括操作中に対象が変わったら残りを送らない', async () => {
  let finish!: (value: { success: boolean }) => void
  calls.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const scope = { current: { id: 'a', generation: 0 } }
  render(<BulkRoutesDialog targets={['r1', 'r2'].map(id => ({ id, name: id, isActive: true } as EntryRoute))} live={['r1', 'r2'].map(id => ({ id, name: id, isActive: true } as EntryRoute))} genreOptions={[]} initialAction="pause" scopeRef={scope} onApplied={vi.fn()} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '2 件に実行する' }))
  expect(calls.update).toHaveBeenCalledTimes(1)
  scope.current = { id: 'b', generation: 1 }
  await act(async () => { finish({ success: true }) })
  expect(calls.update).toHaveBeenCalledTimes(1)
})

it('同じ条件のまま読み直して、まだ送っていない経路が一覧から消えたら送らず「一覧にありません」と出す', async () => {
  let finish!: (value: { success: boolean }) => void
  calls.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const rows = ['r1', 'r2'].map(id => ({ id, name: `経路${id}`, isActive: true } as EntryRoute))
  const applied = vi.fn()
  const view = render(<BulkRoutesDialog targets={rows} live={rows} genreOptions={[]} initialAction="pause" onApplied={applied} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '2 件に実行する' }))
  view.rerender(<BulkRoutesDialog targets={rows} live={[rows[0]]} genreOptions={[]} initialAction="pause" onApplied={applied} onClose={vi.fn()} />)
  await act(async () => { finish({ success: true }) })
  expect(calls.update.mock.calls.map(([id]) => id)).toEqual(['r1'])
  expect(screen.getByText('一覧にありません')).toBeTruthy()
  expect(applied).toHaveBeenCalledWith([])
})

it('自分で止めた経路が一覧から消えていっても、残りの経路は止まらずに送る', async () => {
  let finish!: (value: { success: boolean }) => void
  calls.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue({ success: true })
  const rows = ['r1', 'r2'].map(id => ({ id, name: `経路${id}`, isActive: true } as EntryRoute))
  const view = render(<BulkRoutesDialog targets={rows} live={rows} genreOptions={[]} initialAction="pause" onApplied={vi.fn()} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '2 件に実行する' }))
  view.rerender(<BulkRoutesDialog targets={rows} live={[rows[1]]} genreOptions={[]} initialAction="pause" onApplied={vi.fn()} onClose={vi.fn()} />)
  await act(async () => { finish({ success: true }) })
  expect(calls.update.mock.calls.map(([id]) => id)).toEqual(['r1', 'r2'])
})

it('アカウント切替後の古い一括確認は実行しない', () => {
  const scope = { current: { id: 'a', generation: 0 } }
  const view = render(<BulkRoutesDialog targets={[{ id: 'route-1', name: '人工経路', isActive: true } as EntryRoute]} live={[{ id: 'route-1', name: '人工経路', isActive: true } as EntryRoute]} genreOptions={[]} initialAction="pause" scopeRef={scope} onApplied={vi.fn()} onClose={vi.fn()} />)
  const button = screen.getByRole('button', { name: '1 件に実行する' })
  const key = Object.keys(button).find(k => k.startsWith('__reactProps$'))!
  const old = (button as unknown as Record<string, { onClick: () => void }>)[key].onClick
  scope.current = { id: 'b', generation: 1 }
  view.unmount()
  old()
  expect(calls.update).not.toHaveBeenCalled()
})

it('停止対象が同じ件数でもAからBへ変わったら確かめ直す', async () => {
  const rows = [{ id: 'r1', name: 'A', isActive: true }, { id: 'r2', name: 'B', isActive: false }] as EntryRoute[]
  const props = { targets: rows, genreOptions: [], initialAction: 'pause' as const, onApplied: vi.fn(), onClose: vi.fn() }
  const view = render(<BulkRoutesDialog {...props} live={rows} />)
  view.rerender(<BulkRoutesDialog {...props} live={rows.map(row => ({ ...row, isActive: !row.isActive }))} />)
  calls.update.mockResolvedValue({ success: true })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '1 件に実行する' })) })
  expect(calls.update).not.toHaveBeenCalled()
})
it('流入経路の実行中に消えた二件目を送らない', async () => {
  const rows = [{ id: 'r1', name: 'A', isActive: true }, { id: 'r2', name: 'B', isActive: true }] as EntryRoute[]
  let finish!: (value: { success: boolean }) => void
  calls.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue({ success: true })
  const props = { targets: rows, genreOptions: [], initialAction: 'pause' as const, onApplied: vi.fn(), onClose: vi.fn() }
  const view = render(<BulkRoutesDialog {...props} live={rows} />)
  fireEvent.click(screen.getByRole('button', { name: '2 件に実行する' }))
  view.rerender(<BulkRoutesDialog {...props} live={[rows[0]]} />)
  await act(async () => { finish({ success: true }) })
  expect(calls.update.mock.calls.map(([id]) => id)).toEqual(['r1'])
})
it.each([
  ['pause', true, { isActive: false }],
  ['resume', false, { isActive: true }],
  ['move', true, { genre: null }],
] as const)('%s は選んだ時の版を添え、ほかの人が先に変えた経路だけを残す', async (action, isActive, change) => {
  calls.update.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))
  const onApplied = vi.fn()
  const targets = ['r1', 'r2'].map(id => ({ id, name: id, genre: 'SNS', isActive, updatedAt: `${id}-version` } as EntryRoute))
  render(<BulkRoutesDialog targets={targets} live={targets} genreOptions={['SNS']} initialAction={action} onApplied={onApplied} onClose={vi.fn()} />)
  const button = screen.getByRole('button', { name: '2 件に実行する' })
  await act(async () => { button.click(); button.click() })
  expect(calls.update.mock.calls).toEqual([['r1', { ...change, expectedUpdatedAt: 'r1-version' }], ['r2', { ...change, expectedUpdatedAt: 'r2-version' }]])
  expect(screen.getByRole('dialog').textContent).toContain('ほかの人が先に変えました')
  expect(screen.getByRole('dialog').textContent).toContain('最新の内容を確かめてから')
  expect(onApplied).toHaveBeenCalledExactlyOnceWith(['r2'])
})

it('同じ店のまま途中で書けなくなったら、残りは送らず、一覧を読み直して窓を閉じる', async () => {
  let finish!: (value: { success: boolean }) => void
  calls.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const routes = ['r1', 'r2'].map(id => ({ id, name: id, isActive: true } as EntryRoute))
  const onApplied = vi.fn(); const onClose = vi.fn()
  const view = render(<BulkRoutesDialog targets={routes} live={routes} genreOptions={[]} initialAction="pause" onApplied={onApplied} onClose={onClose} />)
  fireEvent.click(screen.getByRole('button', { name: '2 件に実行する' }))
  view.rerender(<BulkRoutesDialog targets={routes} live={routes} allowed={false} genreOptions={[]} initialAction="pause" onApplied={onApplied} onClose={onClose} />)
  await act(async () => { finish({ success: true }) })
  expect(calls.update).toHaveBeenCalledTimes(1)
  expect(onApplied).toHaveBeenCalledWith(['r2'])
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('一覧の読み込み中は、実行の印を押せない形で出し、理由を添える', () => {
  const routes = [{ id: 'r1', name: 'r1', isActive: true } as EntryRoute]
  render(<BulkRoutesDialog targets={routes} live={routes} loading genreOptions={[]} initialAction="pause" onApplied={vi.fn()} onClose={vi.fn()} />)
  const button = screen.getByRole('button', { name: '1 件に実行する' }) as HTMLButtonElement
  expect(button.disabled || button.getAttribute('aria-disabled') === 'true').toBe(true)
  expect(button.getAttribute('aria-description')).toBe('一覧を読み込んでいます。終わってから押してください')
})
