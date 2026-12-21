// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { useFriendInfoTags } from './use-friend-info-tags'

const net = vi.hoisted(() => ({ list: vi.fn(), add: vi.fn(), create: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, tags: { list: net.list, create: net.create }, friends: { addTag: net.add } } }
})
vi.mock('@/components/shared/toast', () => ({ notifyToast: net.toast }))
const tags = [
  { id: 'a', name: '来店', color: '#123456', lineAccountId: 'shop' },
  { id: 'b', name: '相談', color: '#123456', lineAccountId: 'shop' },
  { id: 'foreign', name: '別の店', color: '#123456', lineAccountId: 'other' },
  { id: 'auto', name: '自動専用', color: '#123456', lineAccountId: 'shop', manualAssignmentAllowed: false },
  { id: 'old', name: '保管済み', color: '#123456', lineAccountId: 'shop', status: 'archived' },
]
type AttachedTag = { id: string; name: string; color: string }
let saved: AttachedTag[]
function useHost({ accountId = 'shop', friendId = 'friend' } = {}) {
  const [local, setLocalTags] = useState<AttachedTag[] | undefined>(saved)
  const [, setMemoSaving] = useState(false)
  const key = `${accountId}:${friendId}`
  const target = useRef(key)
  target.current = key
  const actions = useFriendInfoTags({ friendId, accountId, targetKey: key,
    effectiveTags: local, setLocalTags, setMemoSaving, beginChange: () => () => target.current === key })
  return { ...actions, local }
}
beforeEach(() => {
  saved = []
  net.list.mockImplementation(async (params) => ({ success: true, data: tags.filter(tag => !params?.accountId || tag.lineAccountId === params.accountId) }))
  net.add.mockImplementation(async (_friend, id) => {
    const tag = tags.find(tag => tag.id === id)!
    if (tag.lineAccountId !== 'shop' || tag.manualAssignmentAllowed === false) throw new ApiError(404, 'このタグは付けられません')
    saved = [...saved, tag]
    return { success: true, data: null }
  })
  net.create.mockResolvedValue({ success: true, data: tags[0] })
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('受信箱はその店で手動追加できるタグだけを候補にする', async () => {
  const { result } = renderHook(useHost)
  await waitFor(() => expect(result.current.tagOptions.map(tag => tag.id)).toEqual(['a', 'b']))
  expect(net.list).toHaveBeenCalledWith({ accountId: 'shop' })
})

it('選ぶ→付く→続けてもう1つ付く→保存結果を渡して再マウントしても2つ表示する', async () => {
  const host = renderHook(useHost)
  await waitFor(() => expect(host.result.current.tagOptions.length).toBeGreaterThan(0))
  await act(async () => { await host.result.current.applyTagSelection(['a']) })
  await waitFor(() => expect(saved.map(tag => tag.id)).toEqual(['a']))
  await act(async () => { await host.result.current.applyTagSelection(['a', 'b']) })
  await waitFor(() => expect(saved.map(tag => tag.id)).toEqual(['a', 'b']))
  expect(host.result.current.local?.map(tag => tag.id)).toEqual(['a', 'b'])
  host.unmount()
  const reloaded = renderHook(useHost)
  expect(reloaded.result.current.local?.map(tag => tag.id)).toEqual(['a', 'b'])
})

it('409で失敗した追加だけを戻し、理由を表示して次のタグを追加できる', async () => {
  const { result } = renderHook(useHost)
  await waitFor(() => expect(result.current.tagOptions.length).toBeGreaterThan(0))
  net.add.mockRejectedValueOnce(new ApiError(409, '内容が変更されました。読み直してください。'))
  await act(async () => { await result.current.applyTagSelection(['a']) })
  await waitFor(() => expect(result.current.local).toEqual([]))
  expect(net.toast).toHaveBeenCalledWith(expect.stringContaining('内容が変更されました'), expect.objectContaining({ tone: 'error' }))
  await act(async () => { await result.current.applyTagSelection(['b']) })
  await waitFor(() => expect(saved.map(tag => tag.id)).toEqual(['b']))
  expect(result.current.tagSaving).toBe(false)
})

it('候補から作るタグにも友だちと同じ所属を送る', async () => {
  const { result } = renderHook(useHost)
  await act(async () => { await result.current.createTagForPicker('新規') })
  expect(net.create).toHaveBeenCalledWith({ name: '新規', lineAccountId: 'shop' })
})

it('窓で作った候補を読み直すときも所属を指定し、付けたタグを保つ', async () => {
  const { result } = renderHook(useHost)
  await waitFor(() => expect(result.current.tagOptions.length).toBeGreaterThan(0))
  // 別の窓で作った新しい候補は、決定時にもう一度取得する。
  net.list.mockResolvedValue({ success: true, data: [...tags, { ...tags[0], id: 'new' }] })
  net.add.mockResolvedValue({ success: true, data: null })
  await act(async () => { await result.current.applyTagSelection(['new']) })
  expect(net.list).toHaveBeenLastCalledWith({ accountId: 'shop' })
  expect(net.add).toHaveBeenCalledWith('friend', 'new')
  expect(result.current.local?.map(tag => tag.id)).toEqual(['new'])
})

it('候補の再取得中に相手を変えたら、前の相手への付与を始めない', async () => {
  const { result, rerender } = renderHook(useHost, { initialProps: { accountId: 'shop', friendId: 'friend' } })
  await waitFor(() => expect(result.current.tagOptions.length).toBeGreaterThan(0))
  let finish!: (res: { success: boolean; data: typeof tags }) => void
  net.list.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  let pending!: Promise<void>
  act(() => { pending = result.current.applyTagSelection(['new']) })
  rerender({ accountId: 'shop', friendId: 'other-friend' })
  await act(async () => { finish({ success: true, data: [{ ...tags[0], id: 'new' }] }); await pending })
  expect(net.add).not.toHaveBeenCalled()
})

it('店を切り替えたら古い候補を消し、前の店の遅い応答を採用しない', async () => {
  let finish!: (res: { success: boolean; data: typeof tags }) => void
  net.list.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const { result, rerender } = renderHook(useHost, { initialProps: { accountId: 'shop', friendId: 'friend' } })
  rerender({ accountId: 'other', friendId: 'other-friend' })
  await waitFor(() => expect(result.current.tagOptions.map(tag => tag.id)).toEqual(['foreign']))
  await act(async () => { finish({ success: true, data: tags.slice(0, 2) }) })
  expect(result.current.tagOptions.map(tag => tag.id)).toEqual(['foreign'])
  expect(net.list).toHaveBeenLastCalledWith({ accountId: 'other' })
})

it('次の店の候補を待つ間、表示済みだった前の店の候補を残さない', async () => {
  const { result, rerender } = renderHook(useHost, { initialProps: { accountId: 'shop', friendId: 'friend' } })
  await waitFor(() => expect(result.current.tagOptions.map(tag => tag.id)).toEqual(['a', 'b']))
  let finish!: (res: { success: boolean; data: typeof tags }) => void
  net.list.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  rerender({ accountId: 'other', friendId: 'other-friend' })
  expect(result.current.tagOptions).toEqual([])
  await act(async () => { finish({ success: true, data: tags.filter(tag => tag.id === 'foreign') }) })
  expect(result.current.tagOptions.map(tag => tag.id)).toEqual(['foreign'])
})

it('別店舗のタグを直接指定されても再取得を所属で絞って付けない', async () => {
  const { result } = renderHook(useHost)
  await waitFor(() => expect(result.current.tagOptions.length).toBeGreaterThan(0))
  await act(async () => { await result.current.applyTagSelection(['foreign']) })
  expect(net.list).toHaveBeenLastCalledWith({ accountId: 'shop' })
  expect(net.add).not.toHaveBeenCalled()
  expect(result.current.local).toEqual([])
  expect(net.toast).toHaveBeenCalledWith(expect.stringContaining('候補を読み直して'), expect.objectContaining({ tone: 'error' }))
})

it('候補を読み直している間の2回目は理由を知らせ、最初の選択を消さない', async () => {
  const { result } = renderHook(useHost)
  await waitFor(() => expect(result.current.tagOptions.length).toBeGreaterThan(0))
  let finish!: (res: { success: boolean; data: typeof tags }) => void
  net.list.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  net.add.mockResolvedValue({ success: true, data: null })
  let pending!: Promise<void>
  act(() => { pending = result.current.applyTagSelection(['new']) })
  await act(async () => { await result.current.applyTagSelection(['a']) })
  expect(net.toast).toHaveBeenCalledWith(expect.stringContaining('読み込み中'), expect.objectContaining({ tone: 'error' }))
  await act(async () => { finish({ success: true, data: [{ ...tags[0], id: 'new' }] }); await pending })
  expect(net.add).toHaveBeenCalledExactlyOnceWith('friend', 'new')
  expect(result.current.local?.map(tag => tag.id)).toEqual(['new'])
})
