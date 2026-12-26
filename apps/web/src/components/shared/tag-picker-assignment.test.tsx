// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import TagPickerField from './tag-picker-field'
import { EntityKindField } from './entity-picker-sources'
import SingleFriendActions from '../friends/single-friend-actions'
import TapExtrasField from './tap-extras-field'
import EntitySelect from './entity-select'
import ChoiceExtrasRows from './tap-extras-rows'
import { AudienceSection } from '@/v8/booking-menus/audience-section'

const mocks = vi.hoisted(() => ({ list: vi.fn(), groups: vi.fn(), create: vi.fn(), addTag: vi.fn(), removeTag: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { tags: { list: mocks.list, create: mocks.create }, tagGroups: { list: mocks.groups }, friends: { addTag: mocks.addTag, removeTag: mocks.removeTag, list: async () => ({ success: true, data: { items: [] } }) } } }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('./use-tap-action-sources', () => ({ useTapActionAccount: () => ({ selectedAccountId: 'other' }) }))
const tags = [
  { id: 'manual', name: '来店', lineAccountId: 'shop', manualAssignmentAllowed: true, status: 'active' as const },
  { id: 'auto', name: '自動専用', lineAccountId: 'shop', manualAssignmentAllowed: false, status: 'active' as const },
  { id: 'rank', name: 'ランク：ゴールド', lineAccountId: 'shop', manualAssignmentAllowed: false, status: 'active' as const },
  { id: 'archived', name: '保管済み', lineAccountId: 'shop', manualAssignmentAllowed: true, status: 'archived' as const },
  { id: 'other', name: '別店舗', lineAccountId: 'other', manualAssignmentAllowed: true, status: 'active' as const },
].map(tag => ({ ...tag, color: '#888888', createdAt: '2026-12-11' }))
beforeEach(() => {
  mocks.list.mockResolvedValue({ success: true, data: tags })
  mocks.groups.mockResolvedValue({ success: true, data: [] })
  mocks.addTag.mockResolvedValue({ success: true })
  mocks.removeTag.mockResolvedValue({ success: true })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })
async function open(label = 'タグ') {
  fireEvent.click(screen.getByRole('button', { name: `${label}：選択する` }))
  await screen.findByRole('checkbox', { name: '来店', exact: true })
  return within(screen.getByRole('dialog', { name: 'タグを選ぶ' }))
}
function expectManualOnly() {
  expect(screen.queryByRole('checkbox', { name: '自動専用', exact: true })).toBeNull()
  expect(screen.queryByRole('checkbox', { name: 'ランク：ゴールド', exact: true })).toBeNull()
  expect(screen.queryByRole('checkbox', { name: '保管済み', exact: true })).toBeNull()
  expect(screen.queryByRole('checkbox', { name: '別店舗', exact: true })).toBeNull()
}
test('行操作は友だちの店舗を指定し、再取得後も手動で付けられるタグだけを保存する', async () => {
  render(<SingleFriendActions friendId="friend" friendName="確認用" accountId="shop" tags={tags} initialAction="tag" onDone={() => {}} />)
  const dialog = await open()
  expect(mocks.list).toHaveBeenCalledWith({ accountId: 'shop' })
  expectManualOnly()
  fireEvent.click(dialog.getByRole('checkbox', { name: '来店', exact: true }))
  fireEvent.click(dialog.getByRole('button', { name: '選択する（1件）' }))
  fireEvent.click(screen.getByRole('button', { name: '付ける', exact: true }))
  await waitFor(() => expect(mocks.addTag).toHaveBeenCalledWith('friend', 'manual'))
})
test('手動付与の窓を再表示したときの再取得とその場の新規作成にも同じ候補の判定を使う', async () => {
  const change = vi.fn()
  render(<TagPickerField label="タグ" usage="manual-assignment" options={tags} accountId="shop" value={[]} onChange={change} />)
  let dialog = await open()
  expectManualOnly()
  fireEvent.click(dialog.getByRole('button', { name: 'キャンセル' }))
  mocks.list.mockResolvedValue({ success: true, data: tags.map(tag => tag.id === 'auto' ? { ...tag, manualAssignmentAllowed: true } : tag) })
  dialog = await open()
  await dialog.findByRole('checkbox', { name: '自動専用', exact: true })
  mocks.create.mockResolvedValue({ success: true, data: { ...tags[0], id: 'new', name: '新規' } })
  fireEvent.click(dialog.getByRole('button', { name: 'その場でタグを作る' }))
  fireEvent.change(dialog.getByRole('textbox', { name: '新しいタグの名前' }), { target: { value: '新規' } })
  fireEvent.click(dialog.getByRole('button', { name: '作る', exact: true }))
  await dialog.findByRole('checkbox', { name: '新規', exact: true })
  expect(mocks.create).toHaveBeenCalledWith({ name: '新規', groupId: null, lineAccountId: 'shop' })
  fireEvent.click(dialog.getByRole('button', { name: '選択する（1件）' }))
  expect(change).toHaveBeenCalledWith(['new'])
})
test('条件指定用はランク・自動専用も選べ、既存の保管済み除外だけを保つ', async () => {
  const change = vi.fn()
  render(<EntityKindField kind="tag" label="タグ" options={tags} accountId="shop" value="" onChange={change} />)
  const dialog = await open()
  fireEvent.click(dialog.getByRole('checkbox', { name: 'ランク：ゴールド', exact: true }))
  fireEvent.click(dialog.getByRole('button', { name: '選択する（1件）' }))
  expect(change).toHaveBeenCalledWith('rank')
})
test('直接の条件指定・自動付与設定は手動禁止タグも選べる', async () => {
  const change = vi.fn()
  const view = render(<TagPickerField label="タグ" value={[]} accountId="shop" onChange={change} />)
  let dialog = await open()
  fireEvent.click(dialog.getByRole('checkbox', { name: '自動専用', exact: true }))
  fireEvent.click(dialog.getByRole('button', { name: '選択する（1件）' }))
  expect(change).toHaveBeenCalledWith(['auto'])
  view.unmount()
  render(<TapExtrasField name="ボタン" value={{ tagIds: [] }} tags={tags} accountId="shop" onChange={change} />)
  fireEvent.click(screen.getByRole('button', { name: '押されたときにあわせて行うことを足す' }))
  dialog = await open('ボタンの付けるタグ')
  fireEvent.click(dialog.getByRole('checkbox', { name: 'ランク：ゴールド', exact: true }))
  fireEvent.click(dialog.getByRole('button', { name: '選択する（1件）' }))
  expect(change).toHaveBeenLastCalledWith({ tagIds: ['rank'] })
})
test('友だち一覧と詳細検索が使うEntitySelectも手動禁止・保管済みの候補を保持する', async () => {
  const change = vi.fn()
  render(<EntitySelect kind="tag" aria-label="タグで絞り込む" options={tags.map(tag => ({ value: tag.id, label: tag.name }))} value="" onChange={change} />)
  fireEvent.click(screen.getByRole('button', { name: /タグで絞り込む/ }))
  await screen.findByRole('radio', { name: 'ランク：ゴールド' })
  expect(screen.getByRole('radio', { name: '自動専用' })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: '保管済み' }))
  fireEvent.click(screen.getByRole('button', { name: '選択する', exact: true }))
  expect(change).toHaveBeenCalledWith('archived')
})
test('手動付与は店舗切替前の遅い応答を捨て、所属未選択では候補を出さない', async () => {
  let resolveOld!: (result: unknown) => void
  mocks.list.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
  const props = { label: 'タグ', usage: 'manual-assignment' as const, value: [], onChange: vi.fn() }
  const view = render(<TagPickerField {...props} accountId="other" />)
  fireEvent.click(screen.getByRole('button', { name: 'タグ：選択する' }))
  await waitFor(() => expect(mocks.list).toHaveBeenCalledWith({ accountId: 'other' }))
  view.rerender(<TagPickerField {...props} accountId="shop" />)
  await open()
  await act(async () => { resolveOld({ success: true, data: [tags[4]] }) })
  await waitFor(() => expectManualOnly())
  expect(screen.getByRole('checkbox', { name: '来店', exact: true })).toBeTruthy()
  view.rerender(<TagPickerField {...props} accountId={null} />)
  fireEvent.click(screen.getByRole('button', { name: 'タグ：選択する' }))
  await screen.findByText('当てはまるタグがありません。')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect((screen.getByRole('button', { name: 'その場でタグを作る' }) as HTMLButtonElement).disabled).toBe(true)
})
test('手動付与で候補の状態が更新されたら前に選んだ手動禁止タグは確定へ流さない', async () => {
  const change = vi.fn()
  render(<TagPickerField label="タグ" usage="manual-assignment" accountId="shop" value={['auto']} options={tags} onChange={change} />)
  fireEvent.click(screen.getByRole('button', { name: 'タグ：変更する' }))
  await screen.findByRole('checkbox', { name: '来店', exact: true })
  await screen.findByRole('button', { name: '選択する（0件）' })
  expectManualOnly()
  fireEvent.click(screen.getByRole('button', { name: '選択する（0件）' }))
  expect(change).toHaveBeenCalledWith([])
})
test.each([tags[1], tags[4]])('その場の作成応答が候補外（$name）なら手動付与の選択に混ぜない', async rejected => {
  const change = vi.fn()
  mocks.create.mockResolvedValue({ success: true, data: { ...rejected, id: 'new', name: '新規' } })
  render(<TagPickerField label="タグ" usage="manual-assignment" accountId="shop" value={[]} onChange={change} />)
  const dialog = await open()
  fireEvent.click(dialog.getByRole('button', { name: 'その場でタグを作る' }))
  fireEvent.change(dialog.getByRole('textbox', { name: '新しいタグの名前' }), { target: { value: '新規' } })
  fireEvent.click(dialog.getByRole('button', { name: '作る', exact: true }))
  await dialog.findByText('タグを作れませんでした。もう一度お試しください。')
  expect(dialog.queryByRole('checkbox', { name: '新規', exact: true })).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: '選択する（0件）' }))
  expect(change).toHaveBeenCalledWith([])
})

test('予約メニューの表示条件はランク・自動専用を選べる', async () => {
  const change = vi.fn()
  render(<AudienceSection accountId="shop" mode="include_tags" tagIds={[]} onMode={() => {}} onTagIds={change} canEdit friendId="" onFriendId={() => {}} onFriends={() => {}} />)
  const dialog = await open('見せる相手のタグ')
  fireEvent.click(dialog.getByRole('checkbox', { name: 'ランク：ゴールド', exact: true }))
  fireEvent.click(dialog.getByRole('checkbox', { name: '自動専用', exact: true }))
  fireEvent.click(dialog.getByRole('button', { name: '選択する（2件）' }))
  expect(change).toHaveBeenCalledWith(['rank', 'auto'])
})
test('リサーチ選択肢の自動付与も手動禁止タグを選べる', async () => {
  const change = vi.fn()
  render(<ChoiceExtrasRows name="回答" value={{ tagIds: ['manual'] }} tags={tags} accountId="shop" onChange={change} />)
  fireEvent.click(screen.getByRole('button', { name: '押した人に「来店」' }))
  fireEvent.click(screen.getByRole('button', { name: '回答の付けるタグ：変更する' }))
  await screen.findByRole('checkbox', { name: '来店', exact: true })
  fireEvent.click(screen.getByRole('checkbox', { name: '自動専用', exact: true }))
  fireEvent.click(screen.getByRole('button', { name: '選択する（2件）' }))
  expect(change).toHaveBeenCalledWith({ tagIds: ['manual', 'auto'] })
})

test('行操作は手動可のタグを外す既存の操作も保持する', async () => {
  render(<SingleFriendActions friendId="friend" friendName="確認用" accountId="shop" tags={tags} friendTags={[tags[0]]} initialAction="tag" onDone={() => {}} />)
  const dialog = await open()
  fireEvent.click(dialog.getByRole('checkbox', { name: '来店', exact: true }))
  fireEvent.click(dialog.getByRole('button', { name: '選択する（1件）' }))
  fireEvent.click(screen.getByRole('button', { name: '外す', exact: true }))
  await waitFor(() => expect(mocks.removeTag).toHaveBeenCalledWith('friend', 'manual'))
  expect(mocks.addTag).not.toHaveBeenCalled()
})
test('親が候補を更新してもEntityKindFieldは所属・手動可否・使用状態を保持する', async () => {
  const props = { kind: 'tag' as const, label: 'タグ', tagUsage: 'manual-assignment' as const, accountId: 'shop', value: '', onChange: vi.fn() }
  const view = render(<EntityKindField {...props} options={tags} />)
  await open()
  view.rerender(<EntityKindField {...props} options={[...tags]} />)
  await waitFor(() => expect(screen.getByRole('checkbox', { name: '来店', exact: true })).toBeTruthy())
  expectManualOnly()
})

test.each(['付ける', '外す'])('行操作で共通タグを%sことができ、他店舗・手動禁止は除く', async action => {
  const common = { ...tags[0], id: 'common', name: '共通タグ', lineAccountId: null }
  const forbidden = { ...common, id: 'common-auto', name: '共通自動専用', manualAssignmentAllowed: false }
  mocks.list.mockResolvedValue({ success: true, data: [...tags, common, forbidden] })
  render(<SingleFriendActions friendId="friend" friendName="確認用" accountId="shop" tags={[...tags, common, forbidden]} friendTags={action === '外す' ? [common] : []} initialAction="tag" onDone={() => {}} />)
  const dialog = await open()
  fireEvent.click(await dialog.findByRole('checkbox', { name: '共通タグ', exact: true }))
  expect(dialog.queryByRole('checkbox', { name: '共通自動専用', exact: true })).toBeNull()
  expectManualOnly()
  fireEvent.click(dialog.getByRole('button', { name: '選択する（1件）' }))
  fireEvent.click(screen.getByRole('button', { name: action, exact: true }))
  await waitFor(() => expect(action === '付ける' ? mocks.addTag : mocks.removeTag).toHaveBeenCalledWith('friend', 'common'))
})

test('行操作で選択後に候補が手動不可へ更新されたら選択を解除して付与を止める', async () => {
  const view = render(<SingleFriendActions friendId="friend" friendName="確認用" accountId="shop" tags={tags} initialAction="tag" onDone={() => {}} />)
  const dialog = await open()
  fireEvent.click(dialog.getByRole('checkbox', { name: '来店', exact: true }))
  fireEvent.click(dialog.getByRole('button', { name: '選択する（1件）' }))
  expect((screen.getByRole('button', { name: '付ける', exact: true }) as HTMLButtonElement).disabled).toBe(false)

  view.rerender(<SingleFriendActions friendId="friend" friendName="確認用" accountId="shop" tags={tags.map(tag => tag.id === 'manual' ? { ...tag, manualAssignmentAllowed: false } : tag)} initialAction="tag" onDone={() => {}} />)
  await waitFor(() => expect((screen.getByRole('button', { name: '付ける', exact: true }) as HTMLButtonElement).disabled).toBe(true))
  fireEvent.click(screen.getByRole('button', { name: '付ける', exact: true }))
  expect(mocks.addTag).not.toHaveBeenCalled()
})
