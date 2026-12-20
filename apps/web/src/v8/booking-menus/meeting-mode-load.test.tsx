// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), saveUrl: vi.fn() }))
vi.mock('@/lib/api/helpers/gap1', () => ({ bookingCalendarApi: { getMenuUrl: mocks.get, saveMenuUrl: mocks.saveUrl } }))
vi.mock('@/lib/api', () => ({ fetchApi: mocks.save }))
import { MeetingModeCard, useMenuMeeting, type MeetingMode } from './meeting-mode'

function Example({ readOnly = false }: { readOnly?: boolean }) {
  const state = useMenuMeeting('account', 'menu', 'online')
  return <MeetingModeCard state={state} readOnly={readOnly} />
}
afterEach(() => { cleanup(); vi.resetAllMocks() })

it.each([false, true])('会議 URL の取得失敗を知らせ、読み直しで復旧する（閲覧のみ: %s）', async (readOnly) => {
  mocks.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { url: 'https://example.com/meeting', version: 1 } })
  render(<Example readOnly={readOnly} />)
  await screen.findByText('会議の URL を読み込めませんでした。')
  fireEvent.click(screen.getByRole('button', { name: '会議の URL を読み直す' }))
  if (readOnly) await screen.findByText(/https:\/\/example.com\/meeting/)
  else expect((await screen.findByLabelText('メニューの固定の URL') as HTMLInputElement).value).toBe('https://example.com/meeting')
  expect(screen.queryByText('会議の URL を読み込めませんでした。')).toBeNull()
})

it('アカウントを読み込み中は失敗や読み直しを表示しない', () => {
  function Pending() {
    const state = useMenuMeeting(null, 'menu', 'online')
    return <MeetingModeCard state={state} readOnly={false} />
  }
  render(<Pending />)
  expect(screen.getByText('会議の URL を読み込んでいます。')).toBeTruthy()
  expect(screen.queryByText('会議の URL を読み込めませんでした。')).toBeNull()
  expect(screen.queryByRole('button', { name: '会議の URL を読み直す' })).toBeNull()
  expect(mocks.get).not.toHaveBeenCalled()
})

function EditSavedMeeting({ mode }: { mode: MeetingMode }) {
  // 編集画面と同じく、一覧APIから受け取った会い方を初期値にする。
  const state = useMenuMeeting('account', 'menu', mode)
  return <><MeetingModeCard state={state} readOnly={false} />
    <button onClick={() => { void state.save('menu', 2) }}>会い方を保存</button></>
}

it.each([
  ['online', 'オンライン'],
  ['customer_choice', 'お客さまが選ぶ'],
] as const)('保存した会い方 %s で編集を開き、対面へ戻して保存できる', async (mode, label) => {
  mocks.get.mockResolvedValue({ data: { url: null, version: 0 } })
  mocks.save.mockResolvedValue({ success: true, data: { version: 3 } })
  render(<EditSavedMeeting mode={mode} />)
  expect((screen.getByRole('radio', { name: new RegExp('^' + label) }) as HTMLInputElement).checked).toBe(true)
  fireEvent.click(screen.getByRole('radio', { name: /^対面/ }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '会い方を保存' })) })
  expect(mocks.save).not.toHaveBeenCalled()
  expect((screen.getByRole('radio', { name: /^対面/ }) as HTMLInputElement).checked).toBe(true)
})


it.each([
  [null, 0, 1],
  ['menu', 5, 6],
  ['menu', 5, 7],
] as const)('本体保存後の版で固定URLを保存し、更新後の版を返す（id: %s・読込版: %s・本体保存版: %s）', async (menuId, loadedVersion, menuVersion) => {
  mocks.get.mockResolvedValue({ data: { url: null, version: loadedVersion } })
  // Workerと同じく、メニュー本体とURLは同じ版を照合し、URL保存でも版が進む。
  let currentVersion = menuVersion
  mocks.saveUrl.mockImplementation(async (_account, _id, url, expectedVersion) => {
    if (expectedVersion !== currentVersion) throw new Error('version_conflict')
    return { data: { url, version: ++currentVersion } }
  })
  const { result } = renderHook(() => useMenuMeeting('account', menuId, 'customer_choice'))
  await vi.waitFor(() => expect(result.current.urlStatus).toBe('ready'))
  act(() => {
    result.current.setMode('online')
    result.current.setUrl({ ...result.current.url!, value: 'https://example.com/new' })
  })
  expect(result.current.dirty).toBe(true)
  await act(async () => { expect(await result.current.save('menu', menuVersion)).toBe(menuVersion + 1) })
  expect(mocks.save).not.toHaveBeenCalled()
  expect(mocks.saveUrl).toHaveBeenCalledWith('account', 'menu', 'https://example.com/new', menuVersion)
  expect(result.current.url?.version).toBe(menuVersion + 1)
  expect(result.current.dirty).toBe(false)

  // 同じ画面から再保存するときも、直前の本体保存で進んだ版を使う。
  currentVersion += 1
  act(() => result.current.setUrl({ ...result.current.url!, value: 'https://example.com/next' }))
  await act(async () => { expect(await result.current.save('menu', menuVersion + 2)).toBe(menuVersion + 3) })
  expect(mocks.saveUrl).toHaveBeenLastCalledWith('account', 'menu', 'https://example.com/next', menuVersion + 2)
})

it('固定URLを変更しない保存でも本体の版へ揃える', async () => {
  mocks.get.mockResolvedValue({ data: { url: 'https://example.com/saved', version: 5 } })
  const { result } = renderHook(() => useMenuMeeting('account', 'menu', 'online'))
  await vi.waitFor(() => expect(result.current.urlStatus).toBe('ready'))
  await act(async () => { expect(await result.current.save('menu', 6)).toBe(6) })
  expect(mocks.saveUrl).not.toHaveBeenCalled()
  expect(result.current.url?.version).toBe(6)
  expect(result.current.dirty).toBe(false)
})

it('不正な会議URLの保存を黙って成功させない',async()=>{
 const {result}=renderHook(()=>useMenuMeeting('account',null,'online'))
 await vi.waitFor(()=>expect(result.current.urlStatus).toBe('ready'))
 act(()=>result.current.setUrl({...result.current.url!,value:'http://zoom.us/j/test'}))
 await expect(result.current.save('menu',1)).rejects.toThrow('https://')
 expect(mocks.saveUrl).not.toHaveBeenCalled()
 expect(result.current.dirty).toBe(true)
})

it('オンラインのURLを書いて対面へ切り替え保存したら未保存警告を残さない',async()=>{
 mocks.get.mockResolvedValue({data:{url:null,version:1}})
 const {result}=renderHook(()=>useMenuMeeting('account','menu','online'))
 await vi.waitFor(()=>expect(result.current.urlStatus).toBe('ready'))
 act(()=>result.current.setUrl({...result.current.url!,value:'http://zoom.us/j/test'}))
 act(()=>result.current.setMode('in_person'))
 await act(async()=>{await result.current.save('menu',2)})
 expect(result.current.dirty).toBe(false)
 expect(mocks.saveUrl).not.toHaveBeenCalled()
})
