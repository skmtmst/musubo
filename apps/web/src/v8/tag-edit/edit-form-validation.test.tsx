// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { Tag } from '@line-crm/shared'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, commonActions: { ...actual.api.commonActions, resources: async () => ({ success: false, error: 'not configured' }) }, tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) } } }
})
import { TagEditForm } from './edit-form'
import { getPageAction } from '@/test-utils/page-action'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
afterEach(() => { cleanup(); vi.restoreAllMocks() })

/* 押せる保存：統括のタグのひな形は空名でも保存の3つを押せ、押しても保存せずに名前の欄へ移る。 */
test.each(['下書きを保存', '保存して続けて作る', '保存する'])('統括のタグのひな形を作る：空名でも［%s］を押せ、押すと保存せずに名前の赤枠を出して移る', async (label) => {
  const save = vi.fn(), draft = vi.fn(), another = vi.fn()
  render(<TagEditForm tag={{ id: 't1', name: '', status: 'active' } as Tag} groups={[]} dependencies={null} accountId="" readOnly={false} conflict={false} compareBusy={false} onCompare={vi.fn()} onReloadLatest={vi.fn()} retroactiveReference={false} initialActions={[]} saving={false} error="" onCancel={vi.fn()} onSave={save} onDelete={vi.fn()}
    host={{ title: 'タグのひな形を作る', saveLabel: '保存する', description: '', preview: () => null, allowedActionTypes: [], onSaveAnother: another, onSaveDraft: draft, initialValues: { name: '', groupId: '', isStarred: false, linked: false, rewardMiles: 0, referralRewardMiles: 0, multiplierBps: null, multiplierPriority: 0, applyToExisting: false, reapplyPolicy: 'first_only', actions: [] } }} />)
  /* ［保存して続けて作る］は題の「…」のメニューへ移ることがある。利用者と同じく、見えている所かメニューから押す。 */
  const button = getPageAction({ name: label }) as HTMLButtonElement
  expect(button.disabled).toBe(false)
  expect(button.hasAttribute('aria-description')).toBe(false)
  fireEvent.click(button)
  expect(save).not.toHaveBeenCalled(); expect(draft).not.toHaveBeenCalled(); expect(another).not.toHaveBeenCalled()
  expect(document.querySelector('[data-page-heading-actions] button[aria-haspopup="menu"]')?.getAttribute('aria-expanded')).not.toBe('true')
  expect(document.querySelector('[role="menu"]:not([data-closing])')).toBeNull()
  const alert = document.querySelector('[role="alert"][data-missing-input]')
  expect(alert?.textContent).toBe('保存できません。タグ名を入れてください。')
  expect(alert?.closest('[data-sticky-actions]')).not.toBeNull()
  const name = screen.getByLabelText('タグ名')
  await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'))
  await waitFor(() => expect(document.activeElement).toBe(name))
  /* 入れると「保存できません」は消え、メニューを開き直してもメニュー内のボタンに通知は残らない。 */
  fireEvent.change(name, { target: { value: '会員' } })
  expect(document.querySelector('[data-missing-input]')).toBeNull()
  if (label === '保存して続けて作る') {
    const reopened = getPageAction({ name: label })
    expect(reopened.hasAttribute('aria-describedby')).toBe(false)
    expect(document.querySelector('[role="menu"] [data-missing-input]')).toBeNull()
  }
})

test('タグ編集の未入力は名前欄へ移動し、保存も上の重複通知も出さない', () => {
  const save = vi.fn()
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined)
  render(<TagEditForm tag={{ id: 't1', name: '', status: 'active' } as Tag} groups={[]} dependencies={null} accountId="a1" readOnly={false} conflict={false} compareBusy={false} onCompare={vi.fn()} onReloadLatest={vi.fn()} retroactiveReference={false} initialActions={[]} saving={false} error="" onCancel={vi.fn()} onSave={save} onDelete={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'タグを保存する' }))
  const name = screen.getByLabelText('タグ名')
  expect(name.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByText(/保存できません。/)).toBeTruthy()
  expect(document.activeElement).toBe(name)
  expect(scroll).toHaveBeenCalledWith({ block: 'center' })
  expect(screen.getAllByText('タグ名を入力してください')).toHaveLength(1)
  expect(save).not.toHaveBeenCalled()
})

test('保存済みの連動OFFは残ったマイルからONと推測しない（WEB089）', () => {
  const save = vi.fn()
  render(<TagEditForm tag={{ id: 't1', name: 'VIP', status: 'active', linkedEnabled: false, mileageReward: 500 } as Tag} groups={[]} dependencies={null} accountId="a1" readOnly={false} conflict={false} compareBusy={false} onCompare={vi.fn()} onReloadLatest={vi.fn()} retroactiveReference={false} initialActions={[]} saving={false} error="" onCancel={vi.fn()} onSave={save} onDelete={vi.fn()} />)
  expect((screen.getByRole('switch', { name: 'タグ連動' }) as HTMLElement).getAttribute('aria-checked') === 'true').toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'タグを保存する' }))
  expect(save.mock.calls[0][0].linked).toBe(false)
})


test('選んだアクションの前へ実際に差し込み、保存順にも残す（WEB276）', () => {
  const save = vi.fn()
  render(<TagEditForm tag={{ id: 't1', name: 'VIP', status: 'active', linkedEnabled: true } as Tag} groups={[]} dependencies={null} accountId="a1" readOnly={false} conflict={false} compareBusy={false} onCompare={vi.fn()} onReloadLatest={vi.fn()} retroactiveReference={false} initialActions={[
    { id: 'a', type: 'テキスト送信', label: '一通目', timing: 'すぐに' },
    { id: 'b', type: 'テキスト送信', label: '二通目', timing: 'すぐに' },
  ]} saving={false} error="" onCancel={vi.fn()} onSave={save} onDelete={vi.fn()} />)
  fireEvent.click(within(screen.getByRole('region', { name: 'タグ連動' })).getByRole('button', { name: '開く' }))
  fireEvent.click(screen.getByRole('button', { name: '行うことを足す' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'テキストを送る' }))
  fireEvent.change(screen.getByRole('textbox', { name: '送る本文' }), { target: { value: 'ご登録ありがとうございます。' } })
  fireEvent.keyDown(screen.getByRole('button', { name: '3つ目の行うことを並べ替える' }), { key: 'ArrowUp' })
  fireEvent.click(screen.getByRole('button', { name: 'タグを保存する' }))
  expect(save.mock.calls[0][0].actions.map((action: { label: string }) => action.label)).toEqual(['一通目', 'ご登録ありがとうございます。', '二通目'])
})

test('閲覧のみでも連動とマイルの明細を開閉でき、変更の操作は出さない', () => {
  const save = vi.fn(), remove = vi.fn()
  render(<TagEditForm tag={{ id: 't1', name: 'VIP', status: 'active', linkedEnabled: true, mileageReward: 500 } as Tag} groups={[]} dependencies={null} accountId="a1" readOnly conflict={false} compareBusy={false} onCompare={vi.fn()} onReloadLatest={vi.fn()} retroactiveReference={false} initialActions={[]} saving={false} error="" onCancel={vi.fn()} onSave={save} onDelete={remove} />)
  const linked = within(screen.getByRole('region', { name: 'タグ連動' }))
  const open = linked.getByRole('button', { name: '開く' })
  expect((open as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(open)
  expect(linked.getByRole('button', { name: '閉じる' })).toBeTruthy()
  const mileage = within(screen.getByRole('region', { name: 'マイル' }))
  fireEvent.click(mileage.getByRole('button', { name: '開く' }))
  /* ★V8 zOc7f：付いたときに積むマイルは、別の箱「このタグが付いたらマイル」。 */
  const grant = within(screen.getByRole('region', { name: 'このタグが付いたらマイル' }))
  expect(grant.getByText('本人へのマイル付与')).toBeTruthy()
  expect(grant.getByText('500')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'タグを保存する' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'タグを削除する' })).toBeNull()
  expect(screen.queryByRole('button', { name: '複製して作る' })).toBeNull()
  expect(screen.queryByRole('button', { name: '行うことを足す' })).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(save).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled()
})


test('表示設定のサーバー不備は名前・赤枠・最初の焦点に結び付き、切り替えると消える', async () => {
  function FormWithErrors() {
    const errors = useSaveFormErrors()
    return <SaveErrorScope errors={errors}>
      <button onClick={() => errors.apply({ isStarred: '表示設定を確認してください' })}>不備を表示する</button>
      <output aria-label="不備の項目">{errors.listProblems().map(item => item.label).join('、')}</output>
      <TagEditForm tag={{ id: 't1', name: 'VIP', status: 'active', linkedEnabled: false } as Tag} groups={[]} dependencies={null} accountId="a1" readOnly={false} conflict={false} compareBusy={false} onCompare={vi.fn()} onReloadLatest={vi.fn()} retroactiveReference={false} initialActions={[]} saving={false} error="" onCancel={vi.fn()} onSave={vi.fn()} onDelete={vi.fn()} />
    </SaveErrorScope>
  }
  render(<FormWithErrors />)
  const control = screen.getByRole('switch', { name: '友だち一覧に出す' })
  fireEvent.click(screen.getByRole('button', { name: '不備を表示する' }))
  await waitFor(() => expect(document.activeElement).toBe(control))
  expect(screen.getByLabelText('不備の項目').textContent).toBe('友だち一覧に出す')
  expect(control.getAttribute('aria-invalid')).toBe('true')
  expect(control.style.outline).toContain('var(--color-danger)')
  const errorId = control.getAttribute('aria-describedby')!
  expect(document.getElementById(errorId)?.textContent).toBe('表示設定を確認してください')
  fireEvent.click(control)
  expect(control.hasAttribute('aria-invalid')).toBe(false)
  expect(screen.queryByText('表示設定を確認してください')).toBeNull()
})
