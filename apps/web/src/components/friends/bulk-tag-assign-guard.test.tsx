// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import BulkRunDialog from '@/test-utils/friends-bulk-run-dialog'

// 一括付与は「今の店・使用中・手で付けられる（ランク不可）」タグだけを候補にする。単体の付与と同じ判定。
const calls = vi.hoisted(() => ({ preview: vi.fn(), create: vi.fn(), get: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, friends: { ...actual.api.friends, bulkPreview: calls.preview, bulkCreate: calls.create, bulkGet: calls.get } } }
})
vi.mock('@/components/shared/entity-select', () => import('@/test-utils/entity-select-mock'))

const tags = [
  { id: 'manual', name: '来店', lineAccountId: 'shop', manualAssignmentAllowed: true, status: 'active' as const },
  { id: 'auto', name: '自動専用', lineAccountId: 'shop', manualAssignmentAllowed: false, status: 'active' as const },
  { id: 'rank', name: 'ランク：ゴールド', lineAccountId: 'shop', manualAssignmentAllowed: false, status: 'active' as const },
  { id: 'archived', name: '保管済み', lineAccountId: 'shop', manualAssignmentAllowed: true, status: 'archived' as const },
  { id: 'other', name: '別店舗', lineAccountId: 'other', manualAssignmentAllowed: true, status: 'active' as const },
]
const ALL = tags.map((tag) => tag.name)
const props = { open: true, friendIds: ['a', 'b'], selectedFriends: [], tags, accountId: 'shop' as string | null, onClose: () => {}, onDone: () => {} }
const preview = (data: Record<string, unknown> = {}) => ({ success: true, data: { selectedCount: 2, targetCount: 2, excludedCount: 0, accountBreakdown: [], exclusions: [], sample: [], reversible: true, ...data } })

beforeEach(() => {
  calls.preview.mockResolvedValue(preview())
  calls.create.mockResolvedValue({ success: true, data: { id: 'run-1' } })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const dialog = () => within(screen.getByRole('dialog'))
const tagNames = () => [...dialog().getByRole('combobox', { name: 'どのタグ' }).querySelectorAll('option')].filter(option => option.value !== '').map((option) => option.textContent)
const next = () => dialog().getByRole('button', { name: '実行内容を確認 →' }) as HTMLButtonElement

test('タグを付けるは今の店の使用中で手で付けられるタグだけを候補にする', () => {
  render(<BulkRunDialog {...props} />)
  expect(tagNames()).toEqual(['来店'])
})

test('タグを付けるは所属なしの手動可共通タグも候補に含め、自動専用の共通タグは含めない', () => {
  const sharedManual = { id: 'shared-manual', name: '全店共通フォロー', lineAccountId: null, manualAssignmentAllowed: true, status: 'active' as const }
  const sharedAuto = { id: 'shared-auto', name: '全店共通自動', lineAccountId: null, manualAssignmentAllowed: false, status: 'active' as const }
  render(<BulkRunDialog {...props} tags={[...tags, sharedManual, sharedAuto]} />)
  expect(tagNames()).toEqual(['来店', '全店共通フォロー'])
})

test('タグを外すは今までどおり全部のタグから選べる', () => {
  render(<BulkRunDialog {...props} />)
  fireEvent.click(dialog().getByRole('button', { name: 'タグを外す' }))
  expect(tagNames()).toEqual(ALL)
})

test('LINEアカウントが決まっていないときやタグ未登録のときは自然な日本語で案内する', () => {
  render(<BulkRunDialog {...props} accountId={null} />)
  expect(tagNames()).toEqual([])
  expect(dialog().getByText('選べるタグがありません。登録してから、もう一度開いてください。')).toBeTruthy()
  expect(dialog().queryByText(/選べるどのタグ/)).toBeNull()
  fireEvent.click(dialog().getByRole('button', { name: 'タグを外す' }))
  cleanup()
  render(<BulkRunDialog {...props} tags={[]} />)
  fireEvent.click(dialog().getByRole('button', { name: 'タグを外す' }))
  expect(dialog().getByText('選べるタグがありません。登録してから、もう一度開いてください。')).toBeTruthy()
})

test('選んだタグが読み直しで手で付けられなくなったら選択を外し、確認へ進めない', async () => {
  const view = render(<BulkRunDialog {...props} />)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual' } })
  expect(next().disabled).toBe(false)
  view.rerender(<BulkRunDialog {...props} tags={tags.map((tag) => tag.id === 'manual' ? { ...tag, manualAssignmentAllowed: false } : tag)} />)
  expect(next().disabled).toBe(true)
  expect(calls.preview).not.toHaveBeenCalled()
})

test('全員が対象外の確認では理由と人数を出し、実行できない', async () => {
  calls.preview.mockResolvedValue(preview({ targetCount: 0, excludedCount: 2, exclusions: [{ reason: 'このタグは手動で付けられません', count: 2 }] }))
  render(<BulkRunDialog {...props} />)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual' } })
  await act(async () => fireEvent.click(next()))
  const reasons = dialog().getByRole('heading', { name: '対象外の理由' }).parentElement!
  expect(reasons.textContent).toContain('このタグは手動で付けられません')
  expect(reasons.textContent).toContain('2人')
  expect((dialog().getByRole('button', { name: '0人に実行する' }) as HTMLButtonElement).disabled).toBe(true)
  expect(calls.create).not.toHaveBeenCalled()
})

test('結果では失敗した人ごとに理由を出す', async () => {
  calls.get.mockResolvedValue({ success: true, data: {
    id: 'run-1', status: 'partial', operation: { kind: 'add_tag', tagId: 'manual' }, reversible: true,
    successCount: 1, skippedCount: 0, temporaryFailureCount: 0, permanentFailureCount: 1,
    items: [
      { id: 'i-1', friendId: 'a', displayName: '山田', status: 'success', errorMessage: null },
      { id: 'i-2', friendId: 'b', displayName: '佐藤', status: 'permanent_failure', errorMessage: 'このタグは保管済みのため付けられません' },
    ],
  } })
  render(<BulkRunDialog {...props} />)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual' } })
  await act(async () => fireEvent.click(next()))
  await act(async () => fireEvent.click(dialog().getByRole('button', { name: '2人に実行する' })))
  const failed = (await dialog().findByText('佐藤')).closest('li')!
  expect(failed.textContent).toContain('このタグは保管済みのため付けられません')
  expect(dialog().getByText('山田').closest('li')!.textContent).not.toContain('付けられません')
})

test('確認の後に付けられなくなったら実行を作らずに数え直し、最新の0人と理由を確認に出す', async () => {
  const { ApiError } = await import('@/lib/api')
  calls.create.mockRejectedValueOnce(new ApiError(404, 'このタグは手動で付けられません', 'tag_not_assignable'))
  render(<BulkRunDialog {...props} />)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual' } })
  await act(async () => fireEvent.click(next()))
  calls.preview.mockResolvedValue(preview({ targetCount: 0, excludedCount: 2, exclusions: [{ reason: 'このタグは手動で付けられません', count: 2 }] }))
  await act(async () => fireEvent.click(dialog().getByRole('button', { name: '2人に実行する' })))
  expect(calls.preview).toHaveBeenCalledTimes(2)
  expect(dialog().queryByText('この実行は見つかりません', { exact: false })).toBeNull()
  expect(dialog().getByRole('heading', { name: '対象外の理由' }).parentElement!.textContent).toContain('このタグは手動で付けられません2人')
  expect((dialog().getByRole('button', { name: '0人に実行する' }) as HTMLButtonElement).disabled).toBe(true)
  expect(calls.get).not.toHaveBeenCalled()
})

test('付けられなくなった後の数え直しにも失敗したら、今までどおり失敗を出して実行しない', async () => {
  const { ApiError } = await import('@/lib/api')
  calls.create.mockRejectedValueOnce(new ApiError(404, 'このタグは手動で付けられません', 'tag_not_assignable'))
  render(<BulkRunDialog {...props} />)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual' } })
  await act(async () => fireEvent.click(next()))
  calls.preview.mockRejectedValueOnce(new Error('offline'))
  await act(async () => fireEvent.click(dialog().getByRole('button', { name: '2人に実行する' })))
  expect(calls.preview).toHaveBeenCalledTimes(2)
  expect(dialog().getByText('対象を数えられませんでした')).toBeTruthy()
  expect(calls.create).toHaveBeenCalledTimes(1)
  expect(calls.get).not.toHaveBeenCalled()
})

// 確認中に親のタグ一覧が「手で付けられない」に更新され、実行が 404 で断られた後の数え直しの競合。
const withSecond = [...tags, { id: 'manual-2', name: '再来店', lineAccountId: 'shop', manualAssignmentAllowed: true, status: 'active' as const }]
async function rejectAfterTagChanged(recount: Promise<unknown>) {
  const { ApiError } = await import('@/lib/api')
  const view = render(<BulkRunDialog {...props} tags={withSecond} />)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual' } })
  await act(async () => fireEvent.click(next()))
  view.rerender(<BulkRunDialog {...props} tags={withSecond.map((tag) => tag.id === 'manual' ? { ...tag, manualAssignmentAllowed: false } : tag)} />)
  calls.create.mockRejectedValueOnce(new ApiError(404, 'このタグは手動で付けられません', 'tag_not_assignable'))
  calls.preview.mockReturnValueOnce(recount)
  await act(async () => fireEvent.click(dialog().getByRole('button', { name: '2人に実行する' })))
}

test('確認中にタグが付けられなくなっても、数え直しの間に選んだタグを消さず、確認に名前を残す', async () => {
  let resolve!: (value: unknown) => void
  await rejectAfterTagChanged(new Promise((done) => { resolve = done }))
  await act(async () => resolve(preview({ targetCount: 0, excludedCount: 2, exclusions: [{ reason: 'このタグは手動で付けられません', count: 2 }] })))
  expect(calls.preview).toHaveBeenLastCalledWith({ kind: 'explicit', friendIds: ['a', 'b'] }, { kind: 'add_tag', tagId: 'manual' })
  expect(dialog().getByRole('heading', { name: 'タグを付ける' }).parentElement!.textContent).toContain('来店')
  expect(dialog().getByRole('heading', { name: '対象外の理由' }).parentElement!.textContent).toContain('このタグは手動で付けられません2人')
  expect((dialog().getByRole('button', { name: '0人に実行する' }) as HTMLButtonElement).disabled).toBe(true)
  expect(calls.create).toHaveBeenCalledTimes(1)
})

test('確認中にタグが付けられなくなり数え直しも失敗したら、断られた理由を残し、押しても動かない読み直しは出さずに選び直させる', async () => {
  let reject!: (reason: unknown) => void
  await rejectAfterTagChanged(new Promise((_, fail) => { reject = fail }))
  await act(async () => reject(new Error('offline')))
  // 付けられなくなったタグは欄から外れる。外れた入力では数え直せないので、数えられなかった表示と読み直しは残さない。
  expect(dialog().getByRole('alert').textContent).toContain('このタグは手動で付けられません')
  expect(dialog().queryByText('対象を数えられませんでした')).toBeNull()
  expect(dialog().queryByRole('button', { name: 'もう一度読み込む' })).toBeNull()
  expect(tagNames()).toEqual(['再来店'])
  expect(next().disabled).toBe(true)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual-2' } })
  expect(next().disabled).toBe(false)
  calls.preview.mockResolvedValueOnce(preview())
  await act(async () => fireEvent.click(next()))
  expect(calls.preview).toHaveBeenLastCalledWith({ kind: 'explicit', friendIds: ['a', 'b'] }, { kind: 'add_tag', tagId: 'manual-2' })
  expect(dialog().getByRole('heading', { name: 'タグを付ける' }).parentElement!.textContent).toContain('再来店')
  expect(dialog().queryByRole('alert')).toBeNull()
  expect(calls.create).toHaveBeenCalledTimes(1)
})

test('数え直しに失敗しても、タグが手元でまだ付けられるなら「もう一度読み込む」で同じタグを数え直せる', async () => {
  const { ApiError } = await import('@/lib/api')
  render(<BulkRunDialog {...props} />)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual' } })
  await act(async () => fireEvent.click(next()))
  calls.create.mockRejectedValueOnce(new ApiError(404, 'このタグは手動で付けられません', 'tag_not_assignable'))
  calls.preview.mockRejectedValueOnce(new Error('offline'))
  await act(async () => fireEvent.click(dialog().getByRole('button', { name: '2人に実行する' })))
  expect(dialog().getByText('対象を数えられませんでした')).toBeTruthy()
  calls.preview.mockResolvedValueOnce(preview({ targetCount: 0, excludedCount: 2, exclusions: [{ reason: 'このタグは手動で付けられません', count: 2 }] }))
  await act(async () => fireEvent.click(dialog().getByRole('button', { name: 'もう一度読み込む' })))
  expect(calls.preview).toHaveBeenCalledTimes(3)
  expect(dialog().getByRole('heading', { name: 'タグを付ける' }).parentElement!.textContent).toContain('来店')
  expect(calls.create).toHaveBeenCalledTimes(1)
})

test('再集計中に閉じて再度開いた窓には、古い再集計の失敗を出さない', async () => {
  const { ApiError } = await import('@/lib/api')
  let reject!: (reason: unknown) => void
  const view = render(<BulkRunDialog {...props} />)
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual' } })
  await act(async () => fireEvent.click(next()))
  calls.create.mockRejectedValueOnce(new ApiError(404, 'このタグは手動で付けられません', 'tag_not_assignable'))
  calls.preview.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
  await act(async () => fireEvent.click(dialog().getByRole('button', { name: '2人に実行する' })))
  view.rerender(<BulkRunDialog {...props} open={false} />)
  view.rerender(<BulkRunDialog {...props} />)
  await act(async () => reject(new Error('offline')))
  expect(dialog().queryByRole('alert')).toBeNull()
  expect(dialog().queryByText('対象を数えられませんでした')).toBeNull()
  expect(calls.create).toHaveBeenCalledTimes(1)
})

test('断られた理由は、付けられる別のタグを選んだ時点で消す（自動で欄が空になっただけでは残す）', async () => {
  let reject!: (reason: unknown) => void
  await rejectAfterTagChanged(new Promise((_, fail) => { reject = fail }))
  await act(async () => reject(new Error('offline')))
  expect(dialog().getByRole('alert').textContent).toContain('このタグは手動で付けられません')
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'manual-2' } })
  expect(dialog().queryByRole('alert')).toBeNull()
  expect(calls.preview).toHaveBeenCalledTimes(2)
})
