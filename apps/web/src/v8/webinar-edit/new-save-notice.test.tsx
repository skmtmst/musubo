// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'

const fixture = vi.hoisted(() => ({ account: 'account-a', create: vi.fn(), push: vi.fn(), folders: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: fixture.push, replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }), usePathname: () => '/webinars/new', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fixture.account, selectedAccount: { id: fixture.account, name: '見本' }, accounts: [], loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, webinarApi: { ...actual.webinarApi, create: fixture.create, folders: fixture.folders } }
})
import WebinarNew from './new'
beforeEach(() => { fixture.account = 'account-a'; fixture.create.mockReset(); fixture.push.mockReset(); fixture.folders.mockReset().mockResolvedValue({ success: true, data: [] }) })
afterEach(() => { cleanup(); clearToastsForTest() })

it('下書きを保存できたら完了を知らせて一覧へ移る', async () => {
  fixture.create.mockResolvedValueOnce({ data: { id: 'sample-id' } })
  render(<><WebinarNew /><ToastHost /></>)
  fireEvent.change(screen.getByRole('textbox', { name: '名前' }), { target: { value: '見本のウェビナー' } })
  const save = screen.getByRole('button', { name: '下書きを保存' })
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  await act(async () => { fireEvent.click(save) })
  expect(await screen.findByText('ウェビナーの下書きを作成しました。')).toBeTruthy()
  expect(fixture.create).toHaveBeenCalledWith(expect.objectContaining({ slug: expect.stringMatching(/^webinar-\d+$/) }))
  expect(fixture.push).toHaveBeenCalled()
})

it('保存に失敗したら完了を知らせず入力を残す', async () => {
  fixture.create.mockRejectedValueOnce(new Error('save failed'))
  render(<><WebinarNew /><ToastHost /></>)
  fireEvent.change(screen.getByRole('textbox', { name: '名前' }), { target: { value: '見本のウェビナー' } })
  const save = screen.getByRole('button', { name: '下書きを保存' })
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  await act(async () => { fireEvent.click(save) })
  expect(screen.queryByText('ウェビナーの下書きを作成しました。')).toBeNull()
  expect(screen.getByDisplayValue('見本のウェビナー')).toBeTruthy()
  expect(fixture.push).not.toHaveBeenCalled()
})

it('アカウント切替後は古い保存結果で知らせたり移動したりしない', async () => {
  let complete!: (value: unknown) => void
  fixture.create.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  const view = render(<><WebinarNew /><ToastHost /></>)
  fireEvent.change(screen.getByRole('textbox', { name: '名前' }), { target: { value: '見本のウェビナー' } })
  const save = screen.getByRole('button', { name: '下書きを保存' })
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(save)
  fixture.account = 'account-b'
  view.rerender(<><WebinarNew /><ToastHost /></>)
  await act(async () => { complete({ data: { id: 'sample-id' } }) })
  expect(screen.queryByText('ウェビナーの下書きを作成しました。')).toBeNull()
  expect(fixture.push).not.toHaveBeenCalled()
})

it('失敗の応答にIDが含まれていても成功として扱わない', async () => {
  fixture.create.mockResolvedValueOnce({ success: false, data: { id: 'sample-id' } })
  render(<><WebinarNew /><ToastHost /></>)
  fireEvent.change(screen.getByRole('textbox', { name: '名前' }), { target: { value: '見本のウェビナー' } })
  const save = screen.getByRole('button', { name: '下書きを保存' })
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  await act(async () => { fireEvent.click(save) })
  expect(screen.queryByText('ウェビナーの下書きを作成しました。')).toBeNull()
  expect(fixture.push).not.toHaveBeenCalled()
  expect(screen.getByDisplayValue('見本のウェビナー')).toBeTruthy()
})

it('入力不足でも保存を押せて、赤枠と理由を出して名前へ移り、直せば保存できる', async () => {
  fixture.create.mockResolvedValueOnce({ data: { id: 'sample-id' } })
  render(<WebinarNew />)
  const save = screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)
  expect(document.body.textContent).toContain('保存できません。')
  const name = screen.getByRole('textbox', { name: '名前' })
  expect(name.getAttribute('aria-invalid')).toBe('true')
  await waitFor(() => expect(document.activeElement).toBe(name))
  expect(fixture.create).not.toHaveBeenCalled()
  fireEvent.change(name, { target: { value: '入力済みのウェビナー' } })
  expect(name.getAttribute('aria-invalid')).not.toBe('true')
  expect(document.body.textContent).not.toContain('保存できません。')
  await act(async () => { fireEvent.click(save) })
  expect(fixture.create).toHaveBeenCalledOnce()
})

// 理由と欄の検査がずれた故障を作る。missingInput.onPress は保存へ進んではいけない。
const missingReasonOverride = vi.hoisted(() => ({ value: null as string | null }))
vi.mock('@/lib/required-input-reason', async original => {
  const actual = await original<typeof import('@/lib/required-input-reason')>()
  return { ...actual, missingInputsReason: (...args: Parameters<typeof actual.missingInputsReason>) => missingReasonOverride.value ?? actual.missingInputsReason(...args) }
})
beforeEach(() => { missingReasonOverride.value = null })

it.each(['下書きを保存', '動画の設定へ'])('理由と検査がずれてもAPIを呼ばない（ウェビナーを作る：%s）', async label => {
  render(<WebinarNew />)
  const save = screen.getByRole('button', { name: label }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  missingReasonOverride.value = '故障対照の不足理由です。'
  fireEvent.change(screen.getByRole('textbox', { name: '名前' }), { target: { value: '保存できる名前' } })
  await act(async () => { fireEvent.click(save) })
  expect(fixture.create).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('保存できません。故障対照の不足理由です。')
})

it.each(['下書きを保存', '動画の設定へ'])('不正なslugでは保存できませんと赤枠・移動を示し、直せば選んだ方法で保存する：%s', async label => {
  fixture.create.mockResolvedValue({ data: { id: 'sample-id' } })
  render(<WebinarNew />)
  fireEvent.change(screen.getByRole('textbox', { name: '名前' }), { target: { value: '入力済みのウェビナー' } })
  const slug = document.getElementById('webinar-new-slug')!
  fireEvent.change(slug, { target: { value: 'bad slug' } })
  const save = screen.getByRole('button', { name: label }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)
  expect(document.body.textContent).toContain('保存できません。')
  expect(slug.getAttribute('aria-invalid')).toBe('true')
  await waitFor(() => expect(document.activeElement).toBe(slug))
  expect(fixture.create).not.toHaveBeenCalled()
  fireEvent.change(slug, { target: { value: 'valid-slug' } })
  expect(slug.getAttribute('aria-invalid')).not.toBe('true')
  expect(document.body.textContent).not.toContain('保存できません。')
  await act(async () => { fireEvent.click(save) })
  expect(fixture.create).toHaveBeenCalledOnce()
  expect(fixture.push).toHaveBeenCalledWith(label === '下書きを保存' ? '/webinars?highlight=sample-id' : '/webinars/edit?id=sample-id&pane=video')
})

it('フォルダの読み込み中・再読み込み中は保存と次へ進む共通ボタンへ読み込み中の理由を渡す', async () => {
  let resolveRetry!: (value: { success: true; data: never[] }) => void
  fixture.folders
    .mockRejectedValueOnce(new Error('folders down'))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve }))

  render(<WebinarNew />)
  const retryButton = await screen.findByRole('button', { name: 'もう一度読み込む' })
  const draftButton = screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement
  const nextButton = screen.getByRole('button', { name: '動画の設定へ' }) as HTMLButtonElement
  expect(draftButton.disabled).toBe(true)
  expect(draftButton.getAttribute('aria-description')).toBe('フォルダを読み込めていないため保存できません')

  fireEvent.click(retryButton)
  await waitFor(() => {
    expect(draftButton.disabled).toBe(true)
    expect(nextButton.disabled).toBe(true)
    expect(draftButton.getAttribute('aria-description')).toBe('フォルダを読み込んでいます')
    expect(draftButton.getAttribute('title')).toBe('フォルダを読み込んでいます')
    expect(nextButton.getAttribute('aria-description')).toBe('フォルダを読み込んでいます')
    expect(nextButton.getAttribute('title')).toBe('フォルダを読み込んでいます')
  })

  await act(async () => { resolveRetry({ success: true, data: [] }) })
  await waitFor(() => expect(draftButton.disabled).toBe(false))
})
