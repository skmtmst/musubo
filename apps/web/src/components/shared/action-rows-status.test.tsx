// @vitest-environment happy-dom
/*
 * 自動応答の処理の行を開いた欄も、種類ごとの候補の状態どおりに言う。
 * 読み込み中・読めない間は、選んだ対象を「今は選べません」「削除済みの可能性」と言わない。
 */
import { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import InlineActionRowsV8 from './action-rows'
import type { InlineAction } from '@/components/auto-replies/draft-fields'
import type { ActionOptionStatuses } from '@/components/auto-replies/action-options'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [] }) }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ status: 'ready' as const, features: {}, enabled: () => true }) }))

afterEach(cleanup)

const action = (actionType: InlineAction['actionType'], config: Record<string, unknown>): InlineAction => ({ key: 'k1', actionType, config, onFailure: 'continue' })

async function openRow(row: InlineAction, statuses: ActionOptionStatuses, title: string) {
  await act(async () => {
    render(<InlineActionRowsV8 actions={[row]} onChange={() => {}} tags={[]} fields={[]} marks={[]} scenarios={[]} vars={[]} templates={[]} reminders={[]} events={[]} statuses={statuses} />)
  })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: title })) })
}

it('タグの候補を読み込み中なら、開いたタグの欄も読み込み中と言う', async () => {
  await openRow(action('tag', { op: 'add', tagIds: ['t1'] }), { tags: 'loading' }, 'タグを付ける（タグの名前を読み込んでいます）')
  expect(screen.getByRole('button', { name: 'タグ：変更する' }).textContent).toContain('読み込み中…')
})

it('テンプレートの候補を読めない時は、読めなかったと言い、削除済みの可能性とは言わない', async () => {
  await openRow(action('send_template', { templateId: 'tp1' }), { templates: 'error' }, 'テンプレートを送る（テンプレートの名前を読み込めませんでした）')
  expect(document.body.textContent).toContain('テンプレートを読み込めませんでした')
  expect(document.body.textContent).not.toContain('別アカウント・削除済みの可能性')
})

it('テンプレートの候補を読み終えて無い時だけ、削除済みの可能性を知らせる', async () => {
  await openRow(action('send_template', { templateId: 'tp1' }), { templates: 'ready' }, 'テンプレートを送る（選んだテンプレートが見つかりません）')
  expect(document.body.textContent).toContain('保存されている対象はこのアカウントの候補にありません（別アカウント・削除済みの可能性）。選び直すと上書きされます。')
})

it('友だち情報欄の候補を読めない時は、読み込み中のまま止まらず読めなかったと言う', async () => {
  await openRow(action('friend_field', { fieldId: 'f1', op: 'set', value: 'x' }), { fields: 'error' }, '友だち情報を変える（友だち情報欄の名前を読み込めませんでした）')
  expect(document.body.textContent).toContain('友だち情報欄を読み込めませんでした')
})

it('対応マークの候補を読み込み中なら、選んだマークを今は選べないと言わない', async () => {
  await openRow(action('support_mark', { markId: 'm1' }), { marks: 'loading' }, '対応マークを付ける（対応マークの名前を読み込んでいます）')
  expect(document.body.textContent).toContain('読み込み中…')
  expect(document.body.textContent).not.toContain('現在は選べません')
})

it('機能を使っていない種類は、名前を出せないことと設定が残ることを言う', async () => {
  await openRow(action('common_var', { varKey: 'v1', op: 'add', value: '1' }), { vars: 'off' }, '共通情報を変える（共通情報の機能を使っていないため名前を出せません）')
  expect(document.body.textContent).toContain('共通情報の機能を使っていないため、選んだ共通情報の名前を出せません。設定はそのまま残ります。')
})

async function openAddMenu(statuses: ActionOptionStatuses) {
  await act(async () => {
    render(<InlineActionRowsV8 actions={[]} onChange={() => {}} tags={[{ id: 't1', name: 'VIP顧客' }]} fields={[]} marks={[]} scenarios={[]} vars={[]} templates={[]} reminders={[]} events={[]} statuses={statuses} />)
  })
  const add = screen.getByRole('button', { name: '行うことを足す' }) as HTMLButtonElement
  expect(add.disabled).toBe(false)
  await act(async () => { fireEvent.click(add) })
  return (label: string) => screen.getAllByRole('menuitem').find((row) => row.textContent?.includes(label)) as HTMLButtonElement
}
const off = (row: HTMLButtonElement) => row.getAttribute('aria-disabled') === 'true' || row.disabled

it('足す種類は、その種類の候補だけを見て止める。読み込み中・読めない・機能を使っていない理由を出す', async () => {
  const item = await openAddMenu({ tags: 'ready', events: 'loading', templates: 'error', vars: 'off', notificationRules: 'loading' })
  expect(off(item('タグ'))).toBe(false)
  expect(off(item('テキスト'))).toBe(false)
  expect(item('イベント').getAttribute('aria-description')).toBe('イベントの候補を読み込み中です')
  expect(item('テンプレート').getAttribute('aria-description')).toBe('テンプレートの候補を読み込めませんでした。もう一度読み込んでから選んでください')
  expect(item('共通情報').getAttribute('aria-description')).toBe('共通情報の機能を使っていないため選べません')
  expect(item('担当者へ知らせる').getAttribute('aria-description')).toBe('担当者通知の候補を読み込み中です')
})
