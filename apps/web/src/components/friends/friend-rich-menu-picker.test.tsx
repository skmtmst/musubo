// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

/** 友だち1人ぶんのリッチメニューを窓で選ぶ。偽の API だけを使い、本物の LINE には送らない。 */
const fx = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), link: vi.fn(), unlink: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, richMenuGroups: { ...actual.api.richMenuGroups, list: fx.list, get: fx.get, imageUrl: (key: string) => `https://example.test/${key}` }, friends: { ...actual.api.friends, linkRichMenu: fx.link, unlinkRichMenu: fx.unlink } } }
})
vi.mock('@/components/shared/entity-picker-sources', async (original) => {
  const actual = await original<typeof import('@/components/shared/entity-picker-sources')>()
  return { ...actual, useEntityFolders: () => ({ folders: [{ id: 'f1', name: '季節のメニュー', color: '#2563eb' }], failed: false, load: () => {} }) }
})
vi.mock('@/components/shared/toast', () => ({ notifyToast: fx.toast }))

const { ApiError } = await import('@/lib/api')
const { default: FriendRichMenuPicker, currentRichMenuLine } = await import('./friend-rich-menu-picker')

const group = (over: Record<string, unknown>) => ({ id: 'g', accountId: 'acc', name: 'g', chatBarText: 'メニュー', size: 'large', defaultPageId: 'p1', isDefaultForAll: false, status: 'published', publishingAt: null, targetingCondition: null, targetingPriority: 0, targetingEnabled: false, folderId: null, displayOrder: 0, defaultOpen: true, thumbnailR2Key: 'thumb.png', createdAt: '', updatedAt: '', ...over })
const groups = [
  group({ id: 'everyone', name: '通常メニュー', isDefaultForAll: true }),
  group({ id: 'vip', name: 'VIP 向け', folderId: 'f1' }),
  group({ id: 'draft', name: '下書きのメニュー', status: 'draft' }),
  group({ id: 'noimg', name: '画像の無いメニュー', thumbnailR2Key: null }),
]
let onChanged: ReturnType<typeof vi.fn>
let onClose: ReturnType<typeof vi.fn>
function open(current = { id: 'richmenu-everyone', name: 'lhm:a:b', isDefault: true }) {
  return render(<FriendRichMenuPicker friendId="friend-1" accountId="acc" current={current} onChanged={onChanged} onClose={onClose} />)
}
async function pick(name: string) {
  const dialog = await screen.findByRole('dialog', { name: 'リッチメニューを選ぶ' })
  fireEvent.click(await within(dialog).findByRole('radio', { name: new RegExp(name) }))
  fireEvent.click(within(dialog).getByRole('button', { name: '次へ' }))
  return screen.findByRole('dialog', { name: 'リッチメニューを変更しますか？' })
}
beforeEach(() => {
  onChanged = vi.fn(); onClose = vi.fn()
  fx.list.mockReset().mockResolvedValue({ success: true, data: groups })
  fx.get.mockReset().mockResolvedValue({ success: true, data: { ...groups[1], pages: [{ id: 'p1', orderIndex: 0, name: '1', aliasId: 'a', lineRichmenuId: 'richmenu-vip', imageR2Key: 'x', imageContentType: 'image/png', areas: [] }] } })
  fx.link.mockReset().mockResolvedValue({ success: true, data: null })
  fx.unlink.mockReset().mockResolvedValue({ success: true, data: null })
  fx.toast.mockReset()
})
afterEach(() => cleanup())

describe('友だちのリッチメニューを選ぶ窓', () => {
  it('今の状態を1行で出し、候補は公開中だけ。いちばん上に「みんなと同じにする」、画像の無い物は理由つきで押せない', async () => {
    open()
    const dialog = await screen.findByRole('dialog', { name: 'リッチメニューを選ぶ' })
    expect(dialog.textContent).toContain('今は、みんなと同じメニューが出ています。')
    expect(dialog.textContent).not.toMatch(/みんなと同じ.*みんなと同じ.*が出ています/)
    await within(dialog).findByRole('radio', { name: /VIP 向け/ })
    expect(within(dialog).queryByRole('radio', { name: /下書きのメニュー/ })).toBeNull()
    const radios = within(dialog).getAllByRole('radio')
    expect(radios[0]).toBe(within(dialog).getByRole('radio', { name: /みんなと同じにする/ }))
    expect(dialog.textContent).toContain('画像が無いため選べません')
    expect(within(dialog).getByText('季節のメニュー')).toBeTruthy()
    expect(within(dialog).getByRole('link', { name: 'リッチメニューの一覧を開く' }).getAttribute('href')).toBe('/rich-menus')
  })
  it('選ぶと確かめの1段を出し、［変更する］で公開ページの LINE 側の番号を付け、欄の名前をすぐ変える', async () => {
    open()
    const confirm = await pick('VIP 向け')
    expect(confirm.textContent).toContain('この友だちの LINE のメニューがすぐに変わります。')
    const change = within(confirm).getByRole('button', { name: '変更する' })
    fireEvent.click(change)
    fireEvent.click(change)
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ id: 'richmenu-vip', name: 'VIP 向け', isDefault: false }))
    expect(fx.link).toHaveBeenCalledTimes(1)
    expect(fx.link).toHaveBeenCalledWith('friend-1', 'richmenu-vip')
    expect(onClose).toHaveBeenCalled()
  })
  it('「みんなと同じにする」はこの友だちだけの指定を外す', async () => {
    open({ id: 'richmenu-vip', name: 'VIP 向け', isDefault: false })
    const confirm = await pick('みんなと同じにする')
    fireEvent.click(within(confirm).getByRole('button', { name: '変更する' }))
    await waitFor(() => expect(fx.unlink).toHaveBeenCalledWith('friend-1'))
    expect(onChanged).toHaveBeenCalledWith({ id: 'everyone', name: '通常メニュー', isDefault: true })
    expect(fx.link).not.toHaveBeenCalled()
  })
  it('LINE が断ったら知らせを出し、欄の表示は変えない（onChanged を呼ばない）', async () => {
    fx.link.mockRejectedValue(new ApiError(500, 'LINE error'))
    open()
    const confirm = await pick('VIP 向け')
    fireEvent.click(within(confirm).getByRole('button', { name: '変更する' }))
    await within(confirm).findByText(/LINE がメニューの変更を受け付けませんでした/)
    expect(onChanged).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
  it('消されたメニュー（404）は、選び直すよう知らせる', async () => {
    fx.link.mockRejectedValue(new ApiError(404, 'not found'))
    open()
    const confirm = await pick('VIP 向け')
    fireEvent.click(within(confirm).getByRole('button', { name: '変更する' }))
    await within(confirm).findByText(/見つかりません。削除された可能性があります/)
    expect(onChanged).not.toHaveBeenCalled()
  })
  it('条件で自動に切り替える設定がある店では、あとで自動で変わることがあると一言出す', async () => {
    fx.list.mockResolvedValue({ success: true, data: [...groups, group({ id: 'cond', name: '条件のメニュー', targetingEnabled: true })] })
    open()
    const confirm = await pick('VIP 向け')
    expect(confirm.textContent).toContain('あとで自動で変わることがあります')
  })
  it('今の状態の1行：未設定・通常（みんなと同じ）・個別の3つ。「みんなと同じ」を二重に言わない', () => {
    expect(currentRichMenuLine({ id: null, name: null, isDefault: false })).toBe('今は、リッチメニューが出ていません。')
    expect(currentRichMenuLine({ id: null, name: null, isDefault: true })).toBe('今は、リッチメニューが出ていません。')
    expect(currentRichMenuLine({ id: 'everyone', name: '通常メニュー', isDefault: true })).toBe('今は、みんなと同じメニュー（通常メニュー）が出ています。')
    expect(currentRichMenuLine({ id: 'richmenu-everyone', name: 'lhm:a:b', isDefault: true })).toBe('今は、みんなと同じメニューが出ています。')
    expect(currentRichMenuLine({ id: 'r', name: 'VIP 向け', isDefault: false })).toBe('今は、この友だちに個別のメニュー（VIP 向け）が出ています。')
  })
  it('全員向けのメニューが無い店で「みんなと同じにする」と、欄は「設定なし」になる（仮の番号を入れない）', async () => {
    fx.list.mockResolvedValue({ success: true, data: groups.filter((g) => !g.isDefaultForAll) })
    open({ id: 'richmenu-vip', name: 'VIP 向け', isDefault: false })
    const confirm = await pick('みんなと同じにする')
    fireEvent.click(within(confirm).getByRole('button', { name: '変更する' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ id: null, name: null, isDefault: true }))
    expect(currentRichMenuLine(onChanged.mock.calls[0][0])).toBe('今は、リッチメニューが出ていません。')
  })
  it('読み込みに失敗したら読み直せる', async () => {
    fx.list.mockRejectedValueOnce(new Error('network'))
    open()
    const dialog = await screen.findByRole('dialog', { name: 'リッチメニューを選ぶ' })
    await within(dialog).findByText(/リッチメニューを読み込めませんでした/)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'もう一度読み込む' })) })
    await within(dialog).findByRole('radio', { name: /VIP 向け/ })
  })
})
