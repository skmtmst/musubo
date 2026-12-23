// @vitest-environment happy-dom
import { act } from 'react'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FriendDetail } from '@/lib/api'
import type { FriendDetailState } from './use-friend-detail'
import type { FriendDetailPermissions } from './permissions'

const fixture = vi.hoisted(() => ({ accountId: 'account-a', rank: vi.fn(), tags: vi.fn(), add: vi.fn(), remove: vi.fn(), toast: vi.fn(), confirm: undefined as (() => void) | undefined, groups: vi.fn(), createTag: vi.fn(), consentStatus: 'ready' as 'ready' | 'loading' | 'error', consentCanEdit: false, consentDrawerStatus: 'ready' }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fixture.accountId }) }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, tags: { list: fixture.tags, create: fixture.createTag }, tagGroups: { list: fixture.groups }, friends: { addTag: fixture.add, removeTag: fixture.remove } } }
})
vi.mock('@/lib/api/helpers/gap3', () => ({ memberRanksApi: { friend: fixture.rank } }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: fixture.toast }))
/* タグを編集する窓は共通の選ぶ窓。保存の確定（onConfirm）を横取りし、権限を失った後に古い確定を押しても送らないことを見る。 */
vi.mock('@/components/shared/entity-picker', async (original) => {
  const actual = await original<typeof import('@/components/shared/entity-picker')>()
  return { ...actual, EntityMultiPickerDialog: (props: Parameters<typeof actual.EntityMultiPickerDialog>[0]) => { fixture.confirm = () => props.onConfirm(['old', 'new']); return <actual.EntityMultiPickerDialog {...props} /> } }
})
vi.mock('./delivery-consent', () => ({ default: (props: { canEdit: boolean; status: string }) => { fixture.consentCanEdit = props.canEdit; fixture.consentDrawerStatus = props.status; return null }, DeliveryConsentSummary: () => null, useDeliveryConsents: () => ({ rows: [], status: fixture.consentStatus, reload: vi.fn() }) }))

import { FriendSummaryRail } from './overview-tab'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
const tags = [{ id: 'old', name: '既存タグ', color: '#008000' }, { id: 'new', name: '追加タグ', color: '#008000' }]
function rail(friendId: string, loadFriend: () => Promise<void>, canEdit = true, richMenu: { id: string | null; name: string | null; isDefault: boolean } | null = null, friendTags: Array<{ id: string; name: string; color: string }> = [tags[0]]) {
  const friend = { id: friendId, displayName: friendId, tags: friendTags, formSubmissions: [] } as unknown as FriendDetail
  const data = { loadFriend, loadFields: vi.fn(), fieldsStatus: 'ready', hiddenPersonalCount: 0, historyStatus: 'ready', historyItems: [], mileageStatus: 'ready', richMenuStatus: 'ready', richMenu } as unknown as FriendDetailState
  const perms: FriendDetailPermissions = { manage: canEdit, editSupport: canEdit, saveFields: canEdit, canEditField: () => canEdit, viewOnly: !canEdit }
  return <FriendSummaryRail friend={friend} friendId={friendId} data={data} perms={perms} fields={[]} values={{}} realName={friendId} onEditSupport={vi.fn()} />
}
async function openEditor() {
  fireEvent.click(within(screen.getByRole('region', { name: 'タグ' })).getByRole('button', { name: '編集する' }))
  const dialog = await screen.findByRole('dialog', { name: 'タグを編集' })
  await within(dialog).findByRole('checkbox', { name: '追加タグ' })
  return dialog
}
function changeTags(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '追加タグ' }))
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '既存タグ' }))
}

describe('タグ編集の権限と保存後の対象', () => {
  beforeEach(() => {
    fixture.consentStatus = 'ready'
    fixture.accountId = 'account-a'
    fixture.rank.mockReset().mockResolvedValue({ success: true, data: null })
    fixture.tags.mockReset().mockResolvedValue({ success: true, data: tags })
    fixture.groups.mockReset().mockResolvedValue({ success: true, data: [] })
    fixture.add.mockReset().mockResolvedValue({ success: true })
    fixture.remove.mockReset().mockResolvedValue({ success: true })
    fixture.toast.mockReset()
    document.documentElement.dataset.theme = 'v8'
  })
  afterEach(() => { cleanup(); delete document.documentElement.dataset.theme })

  it('役割を確かめられない間は「タグを作る」を出さない', async () => {
    verifiedStaffRole(null)
    render(rail('A', vi.fn(async () => {})))
    const dialog = await openEditor()
    expect(within(dialog).queryByRole('button', { name: 'タグを作る' })).toBeNull()
  })
  it('タグを作れる人は窓の中で作り、作ったタグは選んだ状態になって保存で付く', async () => {
    fixture.createTag.mockReset().mockResolvedValue({ success: true, data: { id: 'made', name: '作ったタグ', color: '#123456', groupId: null } })
    verifiedStaffRole('owner')
    render(rail('A', vi.fn(async () => {})))
    const dialog = await openEditor()
    fireEvent.click(within(dialog).getByRole('button', { name: 'タグを作る' }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: '新しいタグの名前' }), { target: { value: '作ったタグ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '作る' }))
    await within(dialog).findByRole('checkbox', { name: '作ったタグ' })
    expect(fixture.createTag).toHaveBeenCalledWith({ name: '作ったタグ', lineAccountId: 'account-a' })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fixture.add).toHaveBeenCalledWith('A', 'made'))
    verifiedStaffRole(null)
  })
  it('共通の選ぶ窓：左にフォルダ（未分類・色の丸）・上に検索・今付いているタグは選ばれた状態で帯に出る', async () => {
    fixture.groups.mockResolvedValue({ success: true, data: [{ id: 'g1', name: '来店', color: '#2563eb' }] })
    fixture.tags.mockResolvedValue({ success: true, data: [{ ...tags[0], groupId: 'g1' }, { ...tags[1], groupId: null }, { id: 'vip', name: 'VIP', color: '#000', groupId: 'g1' }] })
    render(rail('A', vi.fn(async () => {})))
    const dialog = await openEditor()
    await within(dialog).findByText('来店')
    expect(within(dialog).getByText('未分類')).toBeTruthy()
    expect((within(dialog).getByRole('checkbox', { name: '既存タグ' }) as HTMLInputElement).getAttribute('aria-checked') === 'true' || (within(dialog).getByRole('checkbox', { name: '既存タグ' }) as HTMLInputElement).checked).toBe(true)
    expect(dialog.textContent).toContain('選んだもの：')
    expect(dialog.textContent).toContain('既存タグ')
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'VIP' } })
    await waitFor(() => expect(within(dialog).queryByRole('checkbox', { name: '追加タグ' })).toBeNull())
    expect(within(dialog).getByRole('checkbox', { name: 'VIP' })).toBeTruthy()
  })
  it('保存は今付いているタグとの差だけを送る（増えた分を付け、減った分だけ外す）', async () => {
    render(rail('A', vi.fn(async () => {})))
    const dialog = await openEditor()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '追加タグ' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fixture.add).toHaveBeenCalledTimes(1))
    expect(fixture.add).toHaveBeenCalledWith('A', 'new')
    expect(fixture.remove).not.toHaveBeenCalled()
  })
  it('付いているタグを全部外して保存できる（付いていた分だけ外す）', async () => {
    render(rail('A', vi.fn(async () => {})))
    const dialog = await openEditor()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '既存タグ' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fixture.remove).toHaveBeenCalledWith('A', 'old'))
    expect(fixture.add).not.toHaveBeenCalled()
  })
  it('タグの欄の入口は見出しの「編集する」1つだけ（「＋ 追加」は置かない）', () => {
    render(rail('A', vi.fn(async () => {})))
    const region = screen.getByRole('region', { name: 'タグ' })
    expect(within(region).queryByRole('button', { name: '＋ 追加' })).toBeNull()
    expect(within(region).getAllByRole('button', { name: '編集する' })).toHaveLength(1)
  })
  it('友だちの店で手動追加できる候補を使い、自動専用・保管済みは新しく選ばせない', async () => {
    fixture.tags.mockResolvedValue({ success: true, data: [...tags,
      { id: 'auto', name: '自動専用', color: '#008000', manualAssignmentAllowed: false },
      { id: 'archived', name: '保管済み', color: '#008000', status: 'archived' },
    ] })
    render(rail('A', vi.fn(async () => {})))
    const dialog = await openEditor()
    expect(fixture.tags).toHaveBeenCalledWith({ accountId: 'account-a' })
    expect(within(dialog).queryByRole('checkbox', { name: '自動専用' })).toBeNull()
    expect(within(dialog).queryByRole('checkbox', { name: '保管済み' })).toBeNull()
  })

  it('手で付けられないタグ（会員ランクなど）は候補に出さないが、「見つからない」と言わず、保存で外さない', async () => {
    const rankTag = { id: 'rank-gold', name: 'ゴールド会員', color: '#008000', manualAssignmentAllowed: false }
    fixture.tags.mockResolvedValue({ success: true, data: [...tags, rankTag] })
    render(rail('A', vi.fn(async () => {}), true, null, [tags[0], rankTag]))
    const dialog = await openEditor()
    expect(within(dialog).queryByRole('checkbox', { name: /見つからない/ })).toBeNull()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '追加タグ' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fixture.add).toHaveBeenCalledWith('A', 'new'))
    expect(fixture.remove).not.toHaveBeenCalled()
  })

  it('タグを読めない時は、付いているタグを外す行を出さない', async () => {
    fixture.tags.mockResolvedValue({ success: false, error: 'offline' })
    render(rail('A', vi.fn(async () => {})))
    fireEvent.click(within(screen.getByRole('region', { name: 'タグ' })).getByRole('button', { name: '編集する' }))
    const dialog = await screen.findByRole('dialog', { name: 'タグを編集' })
    await waitFor(() => expect(dialog.textContent).toContain('タグを読み込めませんでした'))
    expect(within(dialog).queryByRole('checkbox', { name: /見つからない/ })).toBeNull()
  })

  it('友だちを切り替えたら前のランクを消し、取得失敗後に読み直せる', async () => {
    const delayed = deferred<{ success: boolean; data: null }>()
    fixture.rank.mockResolvedValueOnce({ success: true, data: { current: { name: 'ゴールド' } } })
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce({ success: true, data: { current: { name: 'シルバー' } } })
    const view = render(rail('A', vi.fn(async () => {})))
    await screen.findByText('会員ランク：ゴールド')
    view.rerender(rail('B', vi.fn(async () => {})))
    expect(screen.queryByText('会員ランク：ゴールド')).toBeNull()
    await act(async () => delayed.resolve({ success: false, data: null }))
    expect(await screen.findByText('会員ランクを読み込めませんでした')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    await screen.findByText('会員ランク：シルバー')
  })

  it('アカウントを切り替えたら同じ友だちでも前のランクを表示しない', async () => {
    const delayed = deferred<{ success: boolean; data: null }>()
    fixture.rank.mockResolvedValueOnce({ success: true, data: { current: { name: 'ゴールド' } } }).mockReturnValueOnce(delayed.promise)
    const view = render(rail('A', vi.fn(async () => {})))
    await screen.findByText('会員ランク：ゴールド')
    fixture.accountId = 'account-b'
    view.rerender(rail('A', vi.fn(async () => {})))
    expect(screen.queryByText('会員ランク：ゴールド')).toBeNull()
    await act(async () => delayed.resolve({ success: false, data: null }))
    expect(await screen.findByText('会員ランクを読み込めませんでした')).toBeTruthy()
  })

  it('切り替え前の遅い応答で現在のランクを上書きしない', async () => {
    const delayed = deferred<{ success: boolean; data: { current: { name: string } } }>()
    fixture.rank.mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce({ success: true, data: { current: { name: 'シルバー' } } })
    const view = render(rail('A', vi.fn(async () => {})))
    view.rerender(rail('B', vi.fn(async () => {})))
    await screen.findByText('会員ランク：シルバー')
    await act(async () => delayed.resolve({ success: true, data: { current: { name: 'ゴールド' } } }))
    expect(screen.queryByText('会員ランク：ゴールド')).toBeNull()
    expect(screen.getByText('会員ランク：シルバー')).toBeTruthy()
  })

  it('配信の受け取りを開いた後に取得失敗したら編集を止める', () => {
    const view = render(rail('A', vi.fn(async () => {})))
    fireEvent.click(within(screen.getByRole('region', { name: '配信の受け取り' })).getByRole('button', { name: '編集する' }))
    expect(fixture.consentCanEdit).toBe(true)
    fixture.consentStatus = 'error'
    view.rerender(rail('A', vi.fn(async () => {})))
    expect(fixture.consentCanEdit).toBe(true)
    expect(fixture.consentDrawerStatus).toBe('error')
  })

  it.each(['loading', 'error'] as const)('配信の受け取りが%sの間は編集を開かない', status => {
    fixture.consentStatus = status
    render(rail('A', vi.fn(async () => {})))
    const action = within(screen.getByRole('region', { name: '配信の受け取り' })).getByRole('button', { name: '編集する' })
    expect((action as HTMLButtonElement).disabled).toBe(true)
  })

  it('開いたあとに権限を失うと窓を閉じ、保持していた保存操作もadd/removeを始めない', async () => {
    const view = render(rail('A', vi.fn(async () => {})))
    const dialog = await openEditor()
    changeTags(dialog)
    const save = within(dialog).getByRole('button', { name: '保存する' })
    const pendingConfirm = fixture.confirm
    expect(pendingConfirm).toBeTypeOf('function')
    view.rerender(rail('A', vi.fn(async () => {}), false))
    fireEvent.click(save)
    await act(async () => { pendingConfirm?.() })
    expect(screen.queryByRole('dialog', { name: 'タグを編集' })).toBeNull()
    for (const el of within(screen.getByRole('region', { name: 'タグ' })).queryAllByRole('button', { name: '編集する' })) expect(((el: HTMLElement) => el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled)(el)).toBe(true)
    expect(fixture.add).not.toHaveBeenCalled()
    expect(fixture.remove).not.toHaveBeenCalled()
  })

  it.each(['success', 'partial', 'exception'] as const)('同じ対象の%s完了は保存結果を表示する', async (outcome) => {
    if (outcome === 'partial') fixture.add.mockResolvedValue({ success: false, error: 'failed' })
    if (outcome === 'exception') fixture.add.mockRejectedValue(new Error('failed'))
    const reload = vi.fn(async () => {})
    render(rail('A', reload))
    const dialog = await openEditor()
    changeTags(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(reload).toHaveBeenCalledOnce())
    if (outcome === 'success') {
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'タグを編集' })).toBeNull())
      expect(fixture.toast).toHaveBeenCalledWith('タグを更新しました')
    } else {
      await within(dialog).findByText(outcome === 'partial' ? '一部のタグを保存できませんでした。現在の内容を読み直してください' : 'タグを保存できませんでした。現在の内容を読み直してください')
    }
  })

  it.each(['success', 'partial', 'exception'].flatMap(outcome => ['friend', 'account'].map(scope => [outcome, scope])))('Aの%s後のreload待機中に%sを替えてもBの窓に作用しない', async (outcome, scope) => {
    if (outcome === 'partial') fixture.add.mockResolvedValue({ success: false, error: 'failed' })
    if (outcome === 'exception') fixture.add.mockRejectedValue(new Error('failed'))
    const reload = deferred<void>()
    const loadA = vi.fn(() => reload.promise)
    const view = render(rail('A', loadA))
    const dialogA = await openEditor()
    changeTags(dialogA)
    fireEvent.click(within(dialogA).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(loadA).toHaveBeenCalledOnce())
    const bTags = deferred<{ success: boolean; data: typeof tags }>()
    fixture.tags.mockReturnValue(bTags.promise)
    if (scope === 'account') fixture.accountId = 'account-b'
    view.rerender(rail(scope === 'friend' ? 'B' : 'A', vi.fn(async () => {})))
    fireEvent.click(within(screen.getByRole('region', { name: 'タグ' })).getByRole('button', { name: '編集する' }))
    const dialogB = await screen.findByRole('dialog', { name: 'タグを編集' })
    await act(async () => { reload.resolve() })
    expect(screen.getByRole('dialog', { name: 'タグを編集' })).toBe(dialogB)
    expect(dialogB.getAttribute('aria-busy')).toBe('true')
    expect(within(dialogB).queryByText(/保存できませんでした/)).toBeNull()
    expect(fixture.toast).not.toHaveBeenCalled()
    expect(within(dialogB).queryByRole('checkbox')).toBeNull()
    await act(async () => { bTags.resolve({ success: true, data: tags }) })
    await within(dialogB).findByRole('checkbox', { name: '追加タグ' })
    expect(within(dialogB).getByRole('button', { name: '保存する' }).getAttribute('aria-disabled')).not.toBe('true')
  })
})

describe('要点の行の文字操作', () => {
  afterEach(() => { cleanup(); verifiedStaffRole(null) })

  it('リッチメニューの欄に内部の番号（lhm:…）を出さず、運用者に分かる名前で出す', () => {
    render(rail('A', vi.fn(async () => {}), true, { id: 'richmenu-0123456789abcdef0123456789abcdef', name: 'lhm:1fc937fa-c84e-4d59-aa71-fb8a2b3c4d5e:0a1b2c3d-1111-2222-3333-444455556666', isDefault: false }))
    const region = screen.getByRole('region', { name: 'リッチメニュー' })
    expect(region.textContent).not.toContain('lhm:')
    expect(region.textContent).toContain('名前のないメニュー')
  })
  it('全員に出しているメニューは「みんなと同じ（名前）」', () => {
    render(rail('A', vi.fn(async () => {}), true, { id: 'richmenu-1', name: '通常メニュー', isDefault: true }))
    expect(screen.getByRole('region', { name: 'リッチメニュー' }).textContent).toContain('みんなと同じ（通常メニュー）')
  })
  it('リッチメニューの「編集する」は別ページへ移らず、選ぶ窓を開く（オーナー・管理者）', async () => {
    verifiedStaffRole('owner')
    render(rail('A', vi.fn(async () => {}), true, { id: 'richmenu-1', name: '通常メニュー', isDefault: true }))
    const section = screen.getByRole('region', { name: 'リッチメニュー' })
    expect(within(section).queryByRole('link')).toBeNull()
    const action = within(section).getByRole('button', { name: '編集する' })
    expect(action.getAttribute('data-variant')).toBe('text')
    expect(within(screen.getByRole('region', { name: 'マイル' })).getByRole('link', { name: '詳細を見る' }).getAttribute('data-inline')).toBe('true')
    expect(within(screen.getByRole('region', { name: '配信の受け取り' })).getByRole('button', { name: '編集する' }).getAttribute('data-variant')).toBe('text')
    fireEvent.click(action)
    expect(await screen.findByRole('dialog', { name: 'リッチメニューを選ぶ' })).toBeTruthy()
    verifiedStaffRole(null)
  })

  it('役割が未確認の間はリンクを出さず変更を止める', () => {
    verifiedStaffRole(null)
    render(rail('A', vi.fn(async () => {}), false))
    const region = screen.getByRole('region', { name: 'リッチメニュー' })
    const action = within(region).getByRole('button', { name: '編集する' }) as HTMLButtonElement
    expect(action.disabled).toBe(true)
    expect(within(region).queryByRole('link')).toBeNull()
  })

  it('閲覧のみでは変更を灰色の理由つきにし、押しても移動しない', async () => {
    verifiedStaffRole('viewer')
    render(rail('A', vi.fn(async () => {}), false))
    const action = within(screen.getByRole('region', { name: 'リッチメニュー' })).getByRole('button', { name: '編集する' })
    expect(action.getAttribute('aria-disabled')).toBe('true')
    expect(action.getAttribute('data-variant')).toBe('text')
    expect(action.getAttribute('href')).toBeNull()
    fireEvent.focus(action)
    expect((await screen.findByRole('tooltip')).textContent).toContain('閲覧のみ')
    expect(fireEvent.keyDown(action, { key: 'Enter' })).toBe(false)
    expect(fireEvent.click(action)).toBe(false)
    expect(screen.queryByRole('dialog', { name: 'リッチメニューを選ぶ' })).toBeNull()
    expect(within(screen.getByRole('region', { name: '配信の受け取り' })).getByRole('button', { name: '見る' })).toBeTruthy()
  })
})
