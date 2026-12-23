// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import BulkRunDialog from '@/test-utils/friends-bulk-run-dialog'

// 自動専用・保管済みのタグを外すと、Worker は取り消せない操作（reversible=false）として返す。
// 画面はその値を正にして、取り消せる案内を出さず、追加の確認を通してから実行し、取り消しの口を出さない。
const calls = vi.hoisted(() => ({ preview: vi.fn(), create: vi.fn(), get: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, friends: { ...actual.api.friends, bulkPreview: calls.preview, bulkCreate: calls.create, bulkGet: calls.get } } }
})
vi.mock('@/components/shared/entity-select', () => import('@/test-utils/entity-select-mock'))

const tags = [
  { id: 'manual', name: '来店', lineAccountId: 'shop', manualAssignmentAllowed: true, status: 'active' as const },
  { id: 'auto', name: '自動専用', lineAccountId: 'shop', manualAssignmentAllowed: false, status: 'active' as const },
]
const irreversible = { selectedCount: 2, targetCount: 2, excludedCount: 0, accountBreakdown: [], exclusions: [], sample: [], reversible: false }

beforeEach(() => {
  calls.preview.mockResolvedValue({ success: true, data: irreversible })
  calls.create.mockResolvedValue({ success: true, data: { id: 'run-1' } })
  calls.get.mockResolvedValue({ success: true, data: {
    id: 'run-1', status: 'success', operation: { kind: 'remove_tag', tagId: 'auto' }, reversible: false,
    successCount: 2, skippedCount: 0, temporaryFailureCount: 0, permanentFailureCount: 0, items: [],
  } })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const dialog = () => within(screen.getByRole('dialog'))
const button = (name: string) => dialog().getByRole('button', { name }) as HTMLButtonElement

test('取り消せないタグの解除は、元に戻せる案内を出さず、確認の印を付けてから実行し、取り消しの口を出さない', async () => {
  render(<BulkRunDialog open friendIds={['a', 'b']} selectedFriends={[]} tags={tags} accountId="shop" onClose={() => {}} onDone={() => {}} />)
  fireEvent.click(button('タグを外す'))
  fireEvent.change(dialog().getByRole('combobox', { name: 'どのタグ' }), { target: { value: 'auto' } })
  await act(async () => fireEvent.click(button('実行内容を確認 →')))

  expect(calls.preview).toHaveBeenCalledWith({ kind: 'explicit', friendIds: ['a', 'b'] }, { kind: 'remove_tag', tagId: 'auto' })
  expect(dialog().queryByText('あとから「取り消し」で元に戻せます')).toBeNull()
  expect(button('2人に実行する').disabled).toBe(true)
  fireEvent.click(button('2人に実行する'))
  expect(calls.create).not.toHaveBeenCalled()

  await act(async () => fireEvent.click(dialog().getByRole('checkbox', { name: /この操作は取り消せません/ })))
  expect(button('2人に実行する').disabled).toBe(false)
  await act(async () => fireEvent.click(button('2人に実行する')))
  expect(calls.create).toHaveBeenCalledWith(
    { kind: 'explicit', friendIds: ['a', 'b'] }, { kind: 'remove_tag', tagId: 'auto' },
    expect.objectContaining({ confirmIrreversible: true, idempotencyKey: expect.any(String) }),
  )

  await dialog().findByText('タグを外すが終わりました。')
  expect(dialog().queryByRole('button', { name: '取り消す' })).toBeNull()
})
