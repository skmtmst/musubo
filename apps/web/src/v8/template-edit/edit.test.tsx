import { interpolationFixture } from '@/test-utils/interpolation-fixtures'
import type { InterpolationCandidatesRequest } from '@line-crm/shared'
// @vitest-environment happy-dom
import { pickMedia } from '@/test-utils/media-picker-mock'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
/*
 * V8 テンプレートの作る・編集（src/v8/template-edit）の動きの試験。V8 のテーマで描いて確かめる。
 * 保存の口・断り方・保存の 409 の帯・差し込み・閲覧のみ（押せない操作を置かない）・クーポン／リサーチの保存。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const templatesApi = vi.hoisted(() => ({ get: vi.fn(), create: vi.fn(), update: vi.fn(), publish: vi.fn(), delete: vi.fn() }))
const listSenders = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/media-picker-dialog', async () => (await import('@/test-utils/media-picker-mock')).mediaPickerMock())
vi.mock('@/lib/api/helpers/gap1', () => ({ lineSenderApi: { list: listSenders } }))
const assetsCreate = vi.hoisted(() => vi.fn())
const assetsPublish = vi.hoisted(() => vi.fn())
const assetsList = vi.hoisted(() => vi.fn())
const assetsUpdate = vi.hoisted(() => vi.fn())
const assetFoldersList = vi.hoisted(() => vi.fn())
const listFolders = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const account = vi.hoisted(() => ({ id: 'account-a' }))
const search = vi.hoisted(() => ({ value: '' }))
const loadExamples = vi.hoisted(() => vi.fn())
vi.mock('@/v8/templates/examples', () => ({ loadTemplateExamples: loadExamples }))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const api = (actual as unknown as { api: Record<string, object> }).api
  return {
    ...actual,
    api: {
      ...api, interpolation: { candidates: async (request: InterpolationCandidatesRequest) => interpolationFixture(request) },
      templates: { ...api.templates, ...templatesApi },
      broadcastMessageAssets: { ...api.broadcastMessageAssets, create: assetsCreate, publish: assetsPublish, list: assetsList, update: assetsUpdate, folders: { list: assetFoldersList } },
      folders: { ...api.folders, list: listFolders },
      friendFields: { list: async () => ({ success: true, data: [{ fieldKey: 'plan', name: 'プラン', canInsertText: true, defaultValue: '定期便' }] }) },
      commonVars: { list: async () => ({ success: true, data: [] }) },
    },
  }
})

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => React.createElement('a', { href, ...rest }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(search.value),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: account.id, accounts: [{ id: 'account-a', name: '然 - NEN -' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => role.value }
})
const narrow = vi.hoisted(() => ({ value: false }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => narrow.value }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }) }))
vi.mock('@/components/auto-replies/inline-action-list', async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  useActionOptions: () => ({ tags: [], fields: [], marks: [], scenarios: [], vars: [], notificationRules: [] }),
}))

import { ApiError } from '@/lib/api'
import TemplateEditV8 from './edit'
import TemplateMessageEditor from './message'
import TemplateAssetEditor from './asset'
import type { TemplateEditHost } from './host'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

const detail = (patch: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    id: 'template-1', name: '予約前日のご案内', category: 'general', folderId: null, messageType: 'text',
    messageContent: '明日のご予約です。', accountId: 'account-a', publishedVersion: 3, draftRevision: 2,
    updatedAt: '2026-10-06T05:02:00Z',
    usedBy: { autoReplies: [], automations: [], scenarioSteps: [], reminderSteps: [], richMenuAreas: [], trackedLinks: [] },
    ...patch,
  },
})

async function flush() {
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() })
}
/* クーポンは独立した画面（/coupons/edit）へ移した。同じ編集部品を、新しい入口と同じ形で開く。 */
async function mount(query = '') {
  search.value = query
  const params = new URLSearchParams(query)
  await act(async () => { root.render(params.get('kind') === 'coupon'
    ? <TemplateAssetEditor key={`coupon:${params.get('id') ?? 'new'}`} id={params.get('id')} kind="coupon" visual={params.get('visual') === '1'} />
    : <TemplateEditV8 />) })
  await flush()
}
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } })

beforeEach(() => {
  document.documentElement.setAttribute('data-theme', 'v8')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  role.value = verifiedStaffRole('owner')
  account.id = 'account-a'
  narrow.value = false
  listSenders.mockReset()
  listSenders.mockResolvedValue({ success: true, data: [] })
  push.mockReset()
  for (const fn of Object.values(templatesApi)) fn.mockReset()
  assetsCreate.mockReset()
  assetsPublish.mockReset()
  assetsList.mockReset()
  assetsUpdate.mockReset()
  assetFoldersList.mockReset()
  assetFoldersList.mockResolvedValue({ success: true, data: [{ id: 'asset-folder-1', name: '販促' }] })
  assetsPublish.mockResolvedValue({ success: true, data: { id: 'asset-1', publishedVersion: 1, draftRevision: 0 } })
  listFolders.mockReset()
  listFolders.mockResolvedValue({ success: true, data: [{ id: 'fol-1', kind: 'template', name: '予約', itemCount: 1 }] })
  templatesApi.get.mockResolvedValue(detail())
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.documentElement.removeAttribute('data-theme')
})

describe('V8 メッセージを作る・編集', () => {
  it('無効になった送り手も控えとプレビューを保ち、本文の保存で送り手を消さない', async () => {
    templatesApi.get.mockResolvedValue(detail({ senderId: 'inactive', sender: { name: '担当の佐藤', iconUrl: 'https://example.test/sato.png' } }))
    templatesApi.update.mockResolvedValue({ success: true, data: { id: 'template-1', publishedVersion: 3, draftRevision: 3 } })
    await mount('id=template-1')
    expect(screen.getByText(/この送り手は現在使えません/)).toBeTruthy()
    expect(screen.getByLabelText('お客さまに表示する送り手').textContent).toBe('担当の佐藤')
    expect(host.querySelector('img[src="https://example.test/sato.png"]')).toBeTruthy()
    expect(screen.queryByText('スタッフ名・アイコンの差し替えはしません。')).toBeNull()
    type(screen.getByLabelText('本文'), '本文だけ更新')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.update).toHaveBeenCalledWith('template-1', expect.objectContaining({ senderId: 'inactive', messageContent: '本文だけ更新' }))
  })

  it('利用中のメッセージの公開確認に対象と環境を出す', async () => {
    templatesApi.get.mockResolvedValue(detail({ usedBy: { autoReplies: [], automations: [], scenarioSteps: [{ stepId: 's', scenarioId: 'scenario', scenarioName: 'ご案内', stepOrder: 1 }], reminderSteps: [], richMenuAreas: [], trackedLinks: [] } }))
    templatesApi.update.mockResolvedValue({ success: true, data: { id: 'template-1', publishedVersion: 3, draftRevision: 3 } })
    await mount('id=template-1')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
    await flush()
    const dialog = screen.getByRole('dialog', { name: 'この内容を公開しますか？' })
    expect(within(dialog).getByText('LINEアカウント')).toBeTruthy()
    expect(within(dialog).getByText('環境')).toBeTruthy()
  })
  it('アカウントを切り替えて戻しても古いメッセージ公開確認を使えない', async () => {
    templatesApi.get.mockResolvedValue(detail({ usedBy: { autoReplies: [], automations: [], scenarioSteps: [{ stepId: 's', scenarioId: 'scenario', scenarioName: 'ご案内', stepOrder: 1 }], reminderSteps: [], richMenuAreas: [], trackedLinks: [] } }))
    templatesApi.update.mockResolvedValue({ success: true, data: { id: 'template-1', publishedVersion: 3, draftRevision: 3 } })
    await mount('id=template-1')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
    await flush()
    const dialog = screen.getByRole('dialog', { name: 'この内容を公開しますか？' })
    const button = within(dialog).getByRole('button', { name: '公開する' })
    const key = Object.keys(button).find(item => item.startsWith('__reactProps$'))!
    const oldClick = (button as unknown as Record<string, { onClick: (event: unknown) => unknown }>)[key].onClick
    account.id = 'account-b'; await act(async () => { root.render(<TemplateEditV8 />) })
    account.id = 'account-a'; await act(async () => { root.render(<TemplateEditV8 />) })
    await act(async () => { await oldClick({ defaultPrevented: false, preventDefault() {}, stopPropagation() {}, currentTarget: button, target: button }) })
    expect(templatesApi.publish).not.toHaveBeenCalled()
  })
  it('新しいメッセージは形の切り替えを出さず、テキストで保存する', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'new-text' } })
    await mount()
    expect(screen.queryByRole('group', { name: 'メッセージの形' })).toBeNull()
    expect(screen.queryByText('形')).toBeNull()
    expect(screen.queryByText(/この形は新しく作れません/)).toBeNull()
    type(screen.getByLabelText('テンプレート名'), '新しい本文')
    type(screen.getByLabelText('本文'), 'こんにちは')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.create).toHaveBeenCalledWith(expect.objectContaining({ messageType: 'text', messageContent: 'こんにちは' }))
  })

  it.each([
    ['flex', JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: '元の本文' }] } }), JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: '直した本文' }] } })],
    ['image', 'https://img.example/old.png', 'https://img.example/new.png'],
  ])('既存の%sは帯を出し、形の切り替えなしで元の形のまま保存できる', async (messageType, messageContent, next) => {
    templatesApi.get.mockResolvedValue(detail({ messageType, messageContent }))
    templatesApi.update.mockResolvedValue({ success: true, data: { id: 'template-1' } })
    await mount('id=template-1')
    expect(screen.getByText('この形は新しく作れません。新しく作るときはカルーセル・リッチメッセージを使ってください。')).toBeTruthy()
    expect(screen.queryByText('形')).toBeNull()
    type(screen.getByLabelText('メッセージ内容'), next)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.update).toHaveBeenCalledWith('template-1', expect.objectContaining({ messageType, messageContent: next }))
  })

  it('見本から作る（?example=）：見本の名前と本文を入れて開き、保存はしない', async () => {
    loadExamples.mockResolvedValue([{ id: 'template-example-booking', name: '予約の受付', body: 'ご予約を受け付けました。' }])
    await mount('example=template-example-booking')
    expect((screen.getByLabelText('テンプレート名') as HTMLInputElement).value).toBe('予約の受付')
    expect((screen.getByLabelText('本文') as HTMLTextAreaElement).value).toBe('ご予約を受け付けました。')
    await new Promise(resolve => setTimeout(resolve, 2200))
    expect(templatesApi.create).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '見本を入れる前に戻す' })) })
    expect((screen.getByLabelText('本文') as HTMLTextAreaElement).value).toBe('')
    expect((screen.getByLabelText('テンプレート名') as HTMLInputElement).value).toBe('')
  })

  it('見本は手動で下書き保存でき、公開や送信をしない', async () => {
    loadExamples.mockResolvedValue([{ id: 'style-sample:salon:care', name: '施術後のお手入れ', body: '保湿のご案内です。' }])
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'sample-draft' } })
    await mount('example=style-sample%3Asalon%3Acare')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.create).toHaveBeenCalledWith(expect.objectContaining({ name: '施術後のお手入れ', messageType: 'text', messageContent: '保湿のご案内です。', accountId: 'account-a' }))
    expect(templatesApi.publish).not.toHaveBeenCalled()
  })

  it('見本の読み込み中に入力した本文を上書きしない', async () => {
    let finish!: (value: Array<{ id: string; name: string; body: string }>) => void
    loadExamples.mockReturnValue(new Promise(resolve => { finish = resolve }))
    await mount('example=delayed')
    type(screen.getByLabelText('本文'), '手で書いた本文')
    await act(async () => finish([{ id: 'delayed', name: '遅い見本', body: '見本の本文' }]))
    expect((screen.getByLabelText('本文') as HTMLTextAreaElement).value).toBe('手で書いた本文')
    expect(screen.queryByRole('button', { name: '見本を入れる前に戻す' })).toBeNull()
  })

  it('店舗を変えたら前の店舗の見本を残さない', async () => {
    loadExamples.mockResolvedValueOnce([{ id: 'salon', name: '施術のお礼', body: 'サロンの本文' }]).mockResolvedValue([])
    await mount('example=salon')
    expect((screen.getByLabelText('本文') as HTMLTextAreaElement).value).toBe('サロンの本文')
    account.id = 'account-b'
    await act(async () => root.render(<TemplateEditV8 />))
    await flush()
    expect((screen.getByLabelText('本文') as HTMLTextAreaElement).value).toBe('')
    expect(templatesApi.create).not.toHaveBeenCalled()
    expect(loadExamples).toHaveBeenLastCalledWith('account-b')
  })

  it.each(['本文', 'テンプレート名'])('A：見本の%sを手直ししてから店を変えても入力を消さない', async field => {
    loadExamples.mockResolvedValueOnce([{ id: 'sample', name: '見本の名前', body: '見本の本文' }]).mockResolvedValue([])
    await mount('example=sample')
    type(screen.getByLabelText(field), '自分で直した内容')
    account.id = 'account-b'
    await act(async () => root.render(<TemplateEditV8 />))
    await flush()
    expect((screen.getByLabelText(field) as HTMLInputElement).value).toBe('自分で直した内容')
  })

  it('手直し後に元の文字へ書き戻していても店の切り替えで消さない', async () => {
    loadExamples.mockResolvedValueOnce([{ id: 'sample', name: '見本の名前', body: '見本の本文' }]).mockResolvedValue([])
    await mount('example=sample')
    type(screen.getByLabelText('本文'), '見本の本文追')
    type(screen.getByLabelText('本文'), '見本の本文')
    account.id = 'account-b'
    await act(async () => root.render(<TemplateEditV8 />))
    await flush()
    expect((screen.getByLabelText('本文') as HTMLInputElement).value).toBe('見本の本文')
  })

  it.each(['本文', 'テンプレート名'])('B：見本を戻して%sを手書きした後、店を変えても見本で上書きしない', async field => {
    loadExamples.mockResolvedValue([{ id: 'sample', name: '見本の名前', body: '見本の本文' }])
    await mount('example=sample')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '見本を入れる前に戻す' })) })
    type(screen.getByLabelText(field), '手書きの内容')
    account.id = 'account-b'
    await act(async () => root.render(<TemplateEditV8 />))
    await flush()
    expect((screen.getByLabelText(field) as HTMLInputElement).value).toBe('手書きの内容')
  })

  it.each(['本文', 'テンプレート名'])('見本の%sを1文字直すと自動保存を再開する', async field => {
    loadExamples.mockResolvedValue([{ id: 'sample', name: '見本の名前', body: '見本の本文' }])
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'auto-sample', publishedVersion: 0, draftRevision: 1 } })
    await mount('example=sample')
    const original = (screen.getByLabelText(field) as HTMLInputElement).value
    type(screen.getByLabelText(field), original + '追')
    await waitFor(() => expect(templatesApi.create).toHaveBeenCalledWith(expect.objectContaining({ [field === '本文' ? 'messageContent' : 'name']: original + '追' })), { timeout: 4500 })
    expect(templatesApi.publish).not.toHaveBeenCalled()
  })

  it('見本が見つからないときは白紙のまま、理由を出す', async () => {
    loadExamples.mockResolvedValue([])
    await mount('example=missing')
    expect((screen.getByLabelText('テンプレート名') as HTMLInputElement).value).toBe('')
    expect(screen.getByText('見本が見つかりませんでした。白紙から作れます。')).toBeTruthy()
  })

  it('作る：名前と本文を書いて下書きを保存すると、選んでいるアカウントで作って一覧へ戻る', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-new' } })
    await mount()
    expect(document.querySelector('[data-design-node="u5YC6"]')).toBeTruthy()
    type(screen.getByLabelText('テンプレート名'), '予約前日のご案内')
    type(screen.getByLabelText('本文'), 'こんにちは')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.create).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'account-a', name: '予約前日のご案内', messageContent: 'こんにちは', folderId: null }))
    expect(push).toHaveBeenCalledWith('/templates?highlight=template-new')
  })

  it('1152 の幅でも共通の入口から見え方を1回で開き、閉じても入力を保つ', async () => {
    narrow.value = true
    await mount()
    expect(document.querySelector('[data-design-node="a1k3d"]')).toBeTruthy()
    type(screen.getByLabelText('テンプレート名'), '確認中の名前')
    type(screen.getByLabelText('本文'), '確認中の本文')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'プレビューを見る' })) })
    await flush()
    const dialog = screen.getByRole('dialog', { name: 'LINEの見え方' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(dialog).queryByRole('button', { name: /見え方.*(?:見る|確認)/ })).toBeNull()
    expect(dialog.querySelector('[data-line-preview-part="phone"]')).toBeTruthy()
    await act(async () => { fireEvent.click(within(dialog).getAllByRole('button', { name: '閉じる' })[0]) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((screen.getByLabelText('テンプレート名') as HTMLInputElement).value).toBe('確認中の名前')
    expect((screen.getByLabelText('本文') as HTMLTextAreaElement).value).toBe('確認中の本文')
  })

  it('名前が空なら保存の口を呼ばず、理由を出す', async () => {
    await mount()
    type(screen.getByLabelText('本文'), 'こんにちは')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.create).not.toHaveBeenCalled()
    // 理由は上の帯ではなく、名前の欄の真下に出る。
    expect(screen.getByRole('alert').textContent).toContain('テンプレート名を入力してください')
    expect(screen.getByLabelText('テンプレート名').getAttribute('aria-invalid')).toBe('true')
  })

  it('名前と本文が空で保存すると、両方の欄が赤くなり真下に理由が出て、1つ目の欄へ移る。直すとその欄の赤は消える', async () => {
    await mount()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(templatesApi.create).not.toHaveBeenCalled()
    const nameInput = screen.getByLabelText('テンプレート名')
    expect(nameInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById('te-name-error')?.textContent).toBe('テンプレート名を入力してください。')
    expect(document.getElementById('te-content-error')?.textContent).toBe('本文を入力してください。')
    expect(document.querySelector('#te-content')?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(nameInput)
    expect(document.querySelector('[data-design-part="validation-summary"]')?.textContent).toContain('2か所直してください：テンプレート名・本文')
    type(nameInput, '予約前日のご案内')
    await flush()
    expect(nameInput.getAttribute('aria-invalid')).toBeNull()
    expect(document.getElementById('te-name-error')).toBeNull()
    expect(document.getElementById('te-content-error')?.textContent).toBe('本文を入力してください。')
    expect(document.querySelector('[data-design-part="validation-summary"]')).toBeNull()
  })

  it('差し込む「名前」を押すと本文へ {{name}} が入り、数が増える', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
    fireEvent.click(await screen.findByRole('button', { name: '名前を差し込む' }))
    await flush()
    expect((screen.getByLabelText('本文') as HTMLTextAreaElement).value).toBe('{{name}}')
    expect(screen.getByText('8 / 5,000')).toBeTruthy()
    expect(screen.getByRole('button', { name: '文字数の数え方' })).toBeTruthy()
  })

  it('本文の文字数は絵文字を1文字と数える（Worker と同じ数え方）', async () => {
    await mount()
    type(screen.getByLabelText('本文'), '🌿🌿🌿')
    await flush()
    expect(screen.getByText('3 / 5,000')).toBeTruthy()
  })

  it('本文が5,001文字なら保存せず、本文の欄に上限と今の文字数を出す', async () => {
    await mount()
    type(screen.getByLabelText('テンプレート名'), '長い本文')
    type(screen.getByLabelText('本文'), 'あ'.repeat(5001))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.create).not.toHaveBeenCalled()
    expect(document.getElementById('te-content-error')?.textContent).toBe('本文は5,000文字までです。いまは5,001文字です。')
  })

  it('絵文字だけで5,000文字ちょうどなら保存できる', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-new' } })
    await mount()
    type(screen.getByLabelText('テンプレート名'), '絵文字の本文')
    type(screen.getByLabelText('本文'), '🌿'.repeat(5000))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.create).toHaveBeenCalledTimes(1)
  })

  it('読んだ版で保存し、成功後の版を次の保存に使う', async () => {
    templatesApi.update
      .mockResolvedValueOnce({ success: true, data: { id: 'template-1', publishedVersion: 3, draftRevision: 3 } })
      .mockResolvedValueOnce({ success: true, data: { id: 'template-1', publishedVersion: 3, draftRevision: 4 } })
    await mount('id=template-1')
    type(screen.getByLabelText('本文'), '最初の変更')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.update).toHaveBeenNthCalledWith(1, 'template-1', expect.objectContaining({ expectedVersion: 3, expectedDraftRevision: 2 }))
    type(screen.getByLabelText('本文'), '次の変更')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.update).toHaveBeenNthCalledWith(2, 'template-1', expect.objectContaining({ expectedVersion: 3, expectedDraftRevision: 3 }))
  })

  it('編集で保存が 409 なら、競合の帯（NCbYn）を出し、主ボタンは「比べてから保存」、比べると違いが出る', async () => {
    templatesApi.update.mockRejectedValue(new ApiError(409, '下書きが書き換わっています'))
    await mount('id=template-1')
    templatesApi.get.mockResolvedValue(detail({ name: '店舗のご案内', messageContent: '最新の本文' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    const band = document.querySelector('[data-design-node="NCbYn"][role="alert"]')
    expect(band?.textContent).toContain('テンプレート「店舗のご案内」を保存しました')
    expect(band?.textContent).toContain('14:02')
    expect(push).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '比べてから保存' })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '違いを比べる' })) })
    await flush()
    expect(document.body.textContent).toContain('本文が違います')
    expect(document.body.textContent).toContain('テンプレート名が違います')
  })

  it('閲覧のみ（staff）では保存・公開・キャンセルを置かず、帯で知らせる。押せないボタンも置かない', async () => {
    role.value = verifiedStaffRole('staff')
    await mount('id=template-1')
    expect(screen.getByText(/閲覧のみ：テンプレートの作成・変更はオーナーと管理者だけができます/)).toBeTruthy()
    for (const name of ['下書きを保存', '保存して公開', 'キャンセル']) expect(screen.queryByRole('button', { name })).toBeNull()
    const disabled = [...document.querySelectorAll('button')].filter((b) => (b as HTMLButtonElement).disabled)
    expect(disabled).toEqual([])
  })
})

describe('V8 テンプレートの下書き自動保存（一斉配信と同じ形）', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
  const status = () => document.querySelector('[data-autosave-status]')?.textContent ?? null

  it('作る：入力が止まって2秒で1件だけ作り、続きは同じテンプレートへ上書きする。帯に「下書き保存済み・n秒前」', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-auto' } })
    templatesApi.update.mockResolvedValue({ success: true, data: { id: 'template-auto' } })
    await mount()
    type(screen.getByLabelText('テンプレート名'), '予約前日のご案内')
    type(screen.getByLabelText('本文'), 'こんにちは')
    expect(status()).toBe('下書きはまだ保存していません')
    await wait(1900)
    expect(templatesApi.create).not.toHaveBeenCalled()
    await wait(200)
    await flush()
    expect(templatesApi.create).toHaveBeenCalledTimes(1)
    expect(status()).toBe('下書き保存済み・0秒前')
    expect(push).not.toHaveBeenCalled()
    await wait(10_000)
    expect(status()).toBe('下書き保存済み・10秒前')

    type(screen.getByLabelText('本文'), 'こんにちは。明日です')
    await wait(2100)
    await flush()
    expect(templatesApi.create).toHaveBeenCalledTimes(1)
    expect(templatesApi.update).toHaveBeenCalledWith('template-auto', expect.objectContaining({ messageContent: 'こんにちは。明日です' }))

    // 手の「下書きを保存」も同じ行への上書き（2件目を作らない）。
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.create).toHaveBeenCalledTimes(1)
  })

  it('自動で作った下書きは変更が保存済みでもキャンセル時に確認する', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-auto', publishedVersion: 0, draftRevision: 1 } })
    await mount()
    type(screen.getByLabelText('テンプレート名'), '案内')
    type(screen.getByLabelText('本文'), 'こんにちは')
    await wait(2100)
    await flush()
    fireEvent.click(screen.getByRole('link', { name: 'キャンセル' }))
    expect(screen.getByRole('button', { name: '下書きを残して移る' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '下書きを削除して移る' })).toBeTruthy()
    expect(push).not.toHaveBeenCalled()
  })

  it('下書きを残す選択では削除せずに移る', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-auto', publishedVersion: 0, draftRevision: 1 } })
    await mount()
    type(screen.getByLabelText('テンプレート名'), '案内')
    type(screen.getByLabelText('本文'), 'こんにちは')
    await wait(2100); await flush()
    fireEvent.click(screen.getByRole('link', { name: 'キャンセル' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを残して移る' })) })
    await flush()
    expect(templatesApi.delete).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalled()
  })

  it('下書きを消すときは作成した版を指定する', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-auto', publishedVersion: 0, draftRevision: 1 } })
    templatesApi.delete.mockResolvedValue({ success: true, data: null })
    await mount()
    type(screen.getByLabelText('テンプレート名'), '案内')
    type(screen.getByLabelText('本文'), 'こんにちは')
    await wait(2100); await flush()
    fireEvent.click(screen.getByRole('link', { name: 'キャンセル' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを削除して移る' })) })
    await flush()
    expect(templatesApi.delete).toHaveBeenCalledWith('template-auto', 1)
    expect(push).toHaveBeenCalled()
  })

  it('削除結果が不明なら一覧で確認する操作を案内する', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-auto', publishedVersion: 0, draftRevision: 1 } })
    templatesApi.delete.mockRejectedValue(new Error('通信断'))
    await mount()
    type(screen.getByLabelText('テンプレート名'), '案内')
    type(screen.getByLabelText('本文'), 'こんにちは')
    await wait(2100); await flush()
    fireEvent.click(screen.getByRole('link', { name: 'キャンセル' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを削除して移る' })) })
    await flush()
    expect(screen.getByText(/削除結果を確認できません/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '下書きを残して移る' })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '一覧で確認する' })) })
    expect(push).toHaveBeenCalledWith('/templates')
  })

  it('下書きの版が変わったら消さずに理由を表示して移らない', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-auto', publishedVersion: 0, draftRevision: 1 } })
    templatesApi.delete.mockRejectedValue(new ApiError(409, '版が変わりました'))
    await mount()
    type(screen.getByLabelText('テンプレート名'), '案内')
    type(screen.getByLabelText('本文'), 'こんにちは')
    await wait(2100); await flush()
    fireEvent.click(screen.getByRole('link', { name: 'キャンセル' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを削除して移る' })) })
    await flush()
    expect(screen.getByText(/下書きの状態が変わったため削除できません/)).toBeTruthy()
    expect(push).not.toHaveBeenCalled()
  })

  it('名前が空のうちは送らず、帯は「まだ保存していません」のまま', async () => {
    await mount()
    type(screen.getByLabelText('本文'), 'こんにちは')
    await wait(5000)
    expect(templatesApi.create).not.toHaveBeenCalled()
    expect(status()).toBe('下書きはまだ保存していません')
  })

  it('保存に失敗したら帯に出し、同じ入力では繰り返さない。「下書きを保存」で手で保存できる', async () => {
    templatesApi.update.mockResolvedValueOnce({ success: false, error: 'サーバが応えませんでした' })
    await mount('id=template-1')
    type(screen.getByLabelText('本文'), '直した本文')
    await wait(2100)
    await flush()
    expect(templatesApi.update).toHaveBeenCalledTimes(1)
    expect(status()).toContain('自動保存できませんでした')
    expect(screen.queryByRole('alert')).toBeNull()
    await wait(10_000)
    expect(templatesApi.update).toHaveBeenCalledTimes(1)
    templatesApi.update.mockResolvedValue({ success: true, data: { id: 'template-1' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.update).toHaveBeenCalledTimes(2)
  })

  it('閲覧のみ（staff）は自動保存しない', async () => {
    role.value = verifiedStaffRole('staff')
    await mount('id=template-1')
    await wait(5000)
    expect(templatesApi.update).not.toHaveBeenCalled()
    expect(status()).toBeNull()
  })
})

describe('V8 クーポン・リサーチを作る', () => {
  it('新規のタイプは割引・円引きで始まり、選んだしかたの欄だけを出す。無料などは欄を出さない', async () => {
    await mount('kind=coupon')
    expect(screen.getByLabelText('クーポンタイプ').textContent).toContain('割引')
    expect(screen.queryByLabelText('テンプレート名')).toBeNull()
    expect(screen.queryByLabelText('獲得条件')).toBeNull()
    expect(screen.getByRole('radio', { name: '円引き' }).getAttribute('aria-checked')).toBe('true')
    expect((screen.getByLabelText('円引きの金額') as HTMLInputElement).disabled).toBe(false)
    for (const label of ['割引率', '割引前の金額', '割引後の金額']) expect(screen.queryByLabelText(label)).toBeNull()
    type(screen.getByLabelText('円引きの金額'), '500')
    fireEvent.click(screen.getByRole('radio', { name: '%引き' }))
    expect((screen.getByLabelText('割引率') as HTMLInputElement).disabled).toBe(false)
    expect(screen.queryByLabelText('円引きの金額')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '円引き' }))
    expect((screen.getByLabelText('円引きの金額') as HTMLInputElement).value).toBe('500')
    fireEvent.click(screen.getByRole('radio', { name: '割引前と割引後の値段' }))
    /* 値段の種類は割引前・割引後を横に並べる。 */
    const before = screen.getByLabelText('割引前の金額'), after = screen.getByLabelText('割引後の金額')
    expect(before.closest('[data-form-row="compact"]')).toBe(after.closest('[data-form-row="compact"]'))
    expect(before.closest('[data-form-row="compact"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '設定なし' }))
    for (const label of ['円引きの金額', '割引率', '割引前の金額', '割引後の金額']) expect(screen.queryByLabelText(label)).toBeNull()
    fireEvent.click(screen.getByLabelText('クーポンタイプ'))
    expect(screen.queryByRole('button', { name: '種類の表示なし' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'キャッシュバック', exact: true }))
    expect(screen.queryByLabelText('円引きの金額')).toBeNull()
    expect((screen.getByLabelText('キャッシュバックの金額') as HTMLInputElement).disabled).toBe(false)
    expect(screen.queryByLabelText('キャッシュバック率')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '%で戻す' }))
    expect(screen.getByLabelText('キャッシュバック率')).toBeTruthy()
    expect(screen.queryByLabelText('キャッシュバックの金額')).toBeNull()
    fireEvent.click(screen.getByLabelText('クーポンタイプ'))
    fireEvent.click(screen.getByRole('button', { name: 'プレゼント', exact: true }))
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('textbox', { name: /金額|率/ })).toBeNull()
  })
  it('画像と特典は1枚のカードで、画像の右に特典、その下に利用条件とクーポンコードを1行に並べる', async () => {
    await mount('kind=coupon')
    const card = screen.getByRole('heading', { name: '画像と特典' }).closest('[data-design-part="card"]') as HTMLElement
    expect(screen.queryByRole('heading', { name: '特典と利用条件' })).toBeNull()
    const row = card.querySelector('[data-coupon-media-row]')!
    expect(within(row as HTMLElement).getByRole('group', { name: '画像を追加' })).toBeTruthy()
    expect(within(row as HTMLElement).getByLabelText('クーポンタイプ')).toBeTruthy()
    expect(within(row as HTMLElement).getByRole('radiogroup', { name: '割引の表示' })).toBeTruthy()
    const useRow = card.querySelector('[data-coupon-use-row]') as HTMLElement
    expect(within(useRow).getByLabelText('利用条件')).toBeTruthy()
    expect(within(useRow).getByRole('group', { name: 'クーポンコードの表示' })).toBeTruthy()
    fireEvent.click(within(useRow).getByRole('button', { name: '表示する' }))
    const code = screen.getByLabelText('表示するコード')
    expect(useRow.contains(code)).toBe(false)
    expect(card.contains(code)).toBe(true)
  })
  it('しかたを切り替えても入れた数は残り、保存では選んだしかたの数だけを送る', async () => {
    assetsCreate.mockResolvedValue({ success: true, data: { id: 'asset-1', publishedVersion: 0, draftRevision: 1 } })
    await mount('kind=coupon&visual=1')
    expect((screen.getByLabelText('割引率') as HTMLInputElement).value).toBe('20')
    fireEvent.click(screen.getByRole('radio', { name: '円引き' }))
    type(screen.getByLabelText('円引きの金額'), '500')
    fireEvent.click(screen.getByRole('radio', { name: '割引前と割引後の値段' }))
    type(screen.getByLabelText('割引前の金額'), '3000')
    type(screen.getByLabelText('割引後の金額'), '2000')
    fireEvent.click(screen.getByRole('radio', { name: '%引き' }))
    expect((screen.getByLabelText('割引率') as HTMLInputElement).value).toBe('20')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
    await flush()
    expect(assetsCreate).toHaveBeenCalledTimes(1)
    expect(assetsCreate.mock.calls[0][0].payload.discount).toEqual({ mode: 'percent', percent: 20 })
    expect(JSON.stringify(assetsCreate.mock.calls[0][0].payload)).not.toMatch(/amountYen|beforeYen|afterYen/)
  })
  it('クーポン：期間が無ければ公開の口を呼ばない', async () => {
    await mount('kind=coupon')
    expect(document.querySelector('[data-design-node="S6FEuB"]')).toBeTruthy()
    type(screen.getByLabelText('クーポン名'), '夏の20%オフ')
    type(screen.getByLabelText('円引きの金額'), '500')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
    await flush()
    expect(assetsCreate).not.toHaveBeenCalled()
    /* ：帯ではなく、開始・終了の欄の真下に理由を出し、開始の欄へ移る。 */
    expect(document.getElementById('te-coupon-start-error')?.textContent).toBe('開始を入力してください')
    expect(document.getElementById('te-coupon-end-error')?.textContent).toBe('終了を入力してください')
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(document.getElementById('te-coupon-start')?.contains(document.activeElement) || document.activeElement?.id === 'te-coupon-start').toBe(true)
  })

  it('クーポン：［友だち全員］を選んだ時だけ openToAll を送る。最初は［配った人だけ］', async () => {
    assetsCreate.mockResolvedValue({ success: true, data: { id: 'asset-1', publishedVersion: 0, draftRevision: 1 } })
    await mount('kind=coupon&visual=1')
    const choice = (name: string) => screen.getByRole('button', { name })
    expect([choice('配った人だけ').getAttribute('aria-pressed'), choice('友だち全員').getAttribute('aria-pressed')]).toEqual(['true', 'false'])
    fireEvent.click(choice('友だち全員'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
    await flush()
    expect(assetsCreate.mock.calls[0][0].payload.openToAll).toBe(true)
  })

  it('クーポン：見本の中身を保存した版で実際に公開する', async () => {
    assetsCreate.mockResolvedValue({ success: true, data: { id: 'asset-1', publishedVersion: 0, draftRevision: 1 } })
    await mount('kind=coupon&visual=1')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
    await flush()
    expect(assetsCreate).toHaveBeenCalledWith(expect.objectContaining({
      lineAccountId: 'account-a',
      folderId: null,
      kind: 'coupon',
      name: '夏の20%オフ',
      payload: expect.objectContaining({ title: '夏の20%オフ', startsAt: '2026-08-01T00:00', endsAt: '2026-08-31T23:59', oncePerFriend: true, folder: '', description: expect.any(String), instructions: expect.any(String), couponType: 'discount', discount: { mode: 'percent', percent: 20 } }),
    }))
    expect(assetsCreate.mock.calls[0][0].payload.description).toBe(assetsCreate.mock.calls[0][0].payload.instructions)
    expect(assetsCreate.mock.calls[0][0].payload).not.toHaveProperty('openToAll')
    expect(assetsPublish).toHaveBeenCalledWith('asset-1', { expectedVersion: 0, expectedDraftRevision: 1 }, expect.any(String))
    /* 初めて公開した直後は、渡し方を選ぶ案内を出す。あとで決めると一覧へ戻る。 */
    expect(push).not.toHaveBeenCalled()
    const guide = screen.getByRole('dialog', { name: 'クーポンを公開しました' })
    expect(guide.textContent).toContain('公開しただけでは、まだ誰にも届いていません。')
    expect(within(guide).getByRole('link', { name: '配信で送る' }).getAttribute('href')).toBe('/broadcasts/new?contentTemplateId=asset-1')
    expect(within(guide).getByRole('link', { name: 'リッチメニューに置く' }).getAttribute('href')).toBe('/rich-menus')
    fireEvent.click(within(guide).getByRole('button', { name: 'あとで決める' }))
    expect(push).toHaveBeenCalledWith('/coupons?highlight=asset-1')
  })

  it('リサーチ：質問を足す・消すと問の数が変わり、選択肢の無い質問は保存を断る', async () => {
    await mount('kind=research')
    expect(document.querySelector('[data-design-node="EsYo4"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /質問を足す/ }))
    await flush()
    expect(screen.getByRole('region', { name: '問 2' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '問 2 を削除する' }))
    await flush()
    expect(screen.queryByRole('region', { name: '問 2' })).toBeNull()
    type(screen.getByLabelText('テンプレート名'), '満足度')
    type(screen.getByLabelText('質問文'), '続けますか？')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(assetsCreate).not.toHaveBeenCalled()
    /* ：選択肢の欄の真下に理由を出し、選択肢の1つ目へ移る。 */
    const choices = screen.getByRole('group', { name: '問 1 の選択肢' })
    expect(choices.nextElementSibling?.textContent).toBe('選択肢を1つ以上入力してください')
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(document.activeElement).toBe(screen.getByLabelText('問 1 の選択肢 1'))
  })

  it('リサーチ：一覧と同じ置き場のフォルダを選び、その ID で保存する', async () => {
    assetsCreate.mockResolvedValue({ success: true, data: { id: 'research-1' } })
    await mount('kind=research')
    type(screen.getByLabelText('テンプレート名'), '満足度')
    type(screen.getByLabelText('質問文'), '続けますか？')
    type(screen.getByLabelText('問 1 の選択肢 1'), 'はい')
    fireEvent.click(screen.getByRole('button', { name: 'フォルダ' }))
    fireEvent.click(await screen.findByText('販促'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(assetsCreate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'research', folderId: 'asset-folder-1' }))
  })

  it('リサーチ：質問の並べ替えは、つまみのドラッグ・上下キー・押して出る「上へ／下へ」で同じ結果になる', async () => {
    const texts = () => screen.getAllByLabelText('質問文').map((el) => (el as HTMLInputElement).value)
    const results: string[][] = []
    for (const how of ['drag', 'key', 'menu'] as const) {
      act(() => root.unmount())
      root = createRoot(host)
      await mount('kind=research')
      // 質問が1つのときは、つまみを出さず理由を言う。
      expect(screen.queryByRole('button', { name: /問 1 の並びを変更する/ })).toBeNull()
      expect(document.querySelector('[data-reorder-disabled]')?.getAttribute('title')).toBe('質問が1つのときは並び替えできません')
      fireEvent.click(screen.getByRole('button', { name: /質問を足す/ }))
      await flush()
      type(screen.getAllByLabelText('質問文')[0], '一問目')
      type(screen.getAllByLabelText('質問文')[1], '二問目')
      const grip = screen.getByRole('button', { name: /問 1 の並びを変更する/ })
      if (how === 'key') fireEvent.keyDown(grip, { key: 'ArrowDown' })
      if (how === 'menu') {
        fireEvent.click(grip)
        fireEvent.click(screen.getByRole('menuitem', { name: /^下へ/ }))
      }
      if (how === 'drag') {
        const target = screen.getByRole('region', { name: '問 2' })
        fireEvent.dragStart(grip)
        fireEvent.dragEnter(target)
        fireEvent.dragOver(target)
        fireEvent.drop(target)
      }
      await flush()
      results.push(texts())
    }
    expect(results).toEqual([['二問目', '一問目'], ['二問目', '一問目'], ['二問目', '一問目']])
  })
})

it('畳んだ右欄は共通の窓で見え方を読め、保存せずに閉じられる', async () => {
  await mount()
  expect(host.querySelector('[data-template-region="preview"]')?.getAttribute('data-preview-narrow')).toBe('hidden')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'プレビューを見る' })) })
  expect(screen.getByRole('dialog', { name: 'LINEの見え方' })).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '閉じる' })) })
  expect(screen.queryByRole('dialog', { name: 'LINEの見え方' })).toBeNull()
  expect(templatesApi.create).not.toHaveBeenCalled()
  expect(templatesApi.update).not.toHaveBeenCalled()
})

it('リサーチ（EsYo4）：選択肢は札の並び。札を押すとその選択肢の「行うこと」が出て、届き方はお客さまが答える画面', async () => {
  await mount('kind=research&visual=1')
  // 問1 は「止めたい」に保存済みの点数が入っているので、読むだけの行と外す操作が出ている。
  const q1 = screen.getByRole('region', { name: '問 1' })
  expect(q1.textContent).toContain('選択肢「止めたい」が選ばれたら')
  expect(q1.textContent).toContain('保存済みのスコア')
  expect(q1.textContent).toContain('+10 点（新しく足せません）')
  expect(q1.textContent).not.toContain('スコアを足す')
  expect(within(q1).queryByRole('spinbutton')).toBeNull()
  expect(within(q1).getByRole('button', { name: '問1の選択肢3の保存済みスコアを外す' })).toBeTruthy()
  expect(within(q1).getByRole('switch', { name: '問 1 を必ず答えてもらう' }).getAttribute('aria-checked')).toBe('true')
  // 問2 は押すまで出さない。札を押すと出る。
  const q2 = screen.getByRole('region', { name: '問 2' })
  expect(q2.textContent).not.toContain('が選ばれたら')
  await act(async () => { fireEvent.focus(within(q2).getByLabelText('問 2 の選択肢 2')) })
  expect(q2.textContent).toContain('選択肢「おやつ」が選ばれたら')
  expect(within(q2).getByRole('button', { name: /行うことを足す/ })).toBeTruthy()
  // 届き方：LINE のトークではなく、答える画面（回答フォームの LIFF と同じ形）。
  const preview = host.querySelector('[data-liff-phone-frame]')
  expect(preview?.textContent).toContain('来月も定期便を続けたいと思いますか？')
  expect(preview?.textContent).toContain('答えを送る')
})

describe('V8 メッセージを作る：フォルダ・読み込めないとき・本文の見え方', () => {
  it('フォルダを選んで保存すると、選んだフォルダの番号を送る', async () => {
    templatesApi.create.mockResolvedValue({ success: true, data: { id: 'template-new' } })
    await mount()
    expect(listFolders).toHaveBeenCalledWith('template', 'account-a')
    type(screen.getByLabelText('テンプレート名'), '予約前日のご案内')
    type(screen.getByLabelText('本文'), 'こんにちは')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'フォルダ' })) })
    const option = await screen.findByRole('option', { name: /予約/ })
    await act(async () => { fireEvent.click(within(option).getByRole('button')) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.create).toHaveBeenCalledWith(expect.objectContaining({ folderId: 'fol-1' }))
  })

  it('既存のテンプレートを読み込めないときは理由を出し、保存の口を押せない形にする', async () => {
    templatesApi.get.mockRejectedValue(new Error('network'))
    await mount('id=template-1')
    expect(document.body.textContent).toContain('読み込めませんでした。開き直してください。')
    for (const name of ['下書きを保存', '保存して公開']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
    }
    expect(templatesApi.update).not.toHaveBeenCalled()
  })

  it('本文のURLを並べ、差し込みは見本の名前で見せ、値を確かめられない差し込みは知らせる', async () => {
    await mount()
    const hint = screen.getByText('URLを入れると、リンクごとの設定がここに出ます。')
    expect(hint.closest('[data-design-part="card"]')).toBeNull()
    expect(screen.queryByRole('heading', { name: '本文の中のURL' })).toBeNull()
    type(screen.getByLabelText('本文'), '{{name}}さん、ご予約はこちら https://example.com/booking {{field.unknown_key}}')
    await flush()
    const tracking = screen.getByRole('switch', { name: 'https://example.com/bookingを短縮して数える（いつもオン）' }) as HTMLButtonElement
    expect(tracking.getAttribute('aria-checked')).toBe('true')
    expect(tracking.disabled).toBe(true)
    expect(tracking.parentElement?.textContent).toContain('短縮して数える（いつもオン・変更できません）')
    const preview = host.querySelector('[data-template-region="preview"]')!
    expect(preview.textContent).toContain('見本 141さん、ご予約はこちら')
    expect(preview.textContent).toContain('値を確認できない差し込みがあります：{{field.unknown_key}}')
  })
})

describe('本文URLの案内と下書き', () => {
  const hintText = 'URLを入れると、リンクごとの設定がここに出ます。'
  const url = 'https://example.com/booking'

  it('URLの追加・重複・削除で名前と本文を保ち、最後の本文だけを保存する', async () => {
    templatesApi.update.mockResolvedValue({ success: true, data: { id: 'template-1' } })
    await mount('id=template-1')
    type(screen.getByLabelText('テンプレート名'), 'URLを確認した下書き')
    const content = screen.getByLabelText('本文')
    const withUrl = `ご予約はこちら ${url} 同じ案内 ${url}`
    type(content, withUrl)
    await flush()
    expect(screen.queryByText(hintText)).toBeNull()
    const heading = screen.getByRole('heading', { name: '本文の中のURL' })
    expect(heading.closest('[data-design-part="card"]')).toBeTruthy()
    const checks = screen.getAllByRole('switch', { name: `${url}を短縮して数える（いつもオン）` }) as HTMLButtonElement[]
    expect(checks).toHaveLength(1)
    expect(checks[0].getAttribute('aria-checked')).toBe('true')
    expect(checks[0].disabled).toBe(true)
    expect(screen.getAllByText('短縮して数える（いつもオン・変更できません）')).toHaveLength(1)
    expect((content as HTMLTextAreaElement).value).toBe(withUrl)
    type(content, 'URLを外してもご予約の本文は残ります。')
    await flush()
    expect(screen.getByText(hintText).closest('[data-design-part="card"]')).toBeNull()
    expect(screen.queryByRole('heading', { name: '本文の中のURL' })).toBeNull()
    expect(screen.queryByText('短縮して数える（いつもオン・変更できません）')).toBeNull()
    expect((screen.getByLabelText('テンプレート名') as HTMLInputElement).value).toBe('URLを確認した下書き')
    expect(templatesApi.update).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.update).toHaveBeenCalledTimes(1)
    expect(templatesApi.update).toHaveBeenCalledWith('template-1', expect.objectContaining({ name: 'URLを確認した下書き', messageType: 'text', messageContent: 'URLを外してもご予約の本文は残ります。', folderId: null, expectedVersion: 3, expectedDraftRevision: 2 }))
    expect(templatesApi.create).not.toHaveBeenCalled()
    expect(templatesApi.publish).not.toHaveBeenCalled()
  })

  it('URLの固定設定を押しても本文を変えず、短縮前の文字列をそのまま保存する', async () => {
    const messageContent = `ご予約はこちら ${url}?from=message&day=1`
    templatesApi.get.mockResolvedValue(detail({ messageContent }))
    templatesApi.update.mockResolvedValue({ success: true, data: { id: 'template-1' } })
    await mount('id=template-1')
    const tracking = screen.getByRole('switch', { name: `${url}?from=message&day=1を短縮して数える（いつもオン）` }) as HTMLButtonElement
    expect(tracking.disabled).toBe(true)
    expect(tracking.getAttribute('aria-checked')).toBe('true')
    expect(tracking.parentElement?.textContent).toContain('短縮して数える（いつもオン・変更できません）')
    fireEvent.click(tracking)
    expect(templatesApi.update).not.toHaveBeenCalled()
    expect((screen.getByLabelText('本文') as HTMLTextAreaElement).value).toBe(messageContent)
    type(screen.getByLabelText('テンプレート名'), 'URLを保つ下書き')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    await flush()
    expect(templatesApi.update).toHaveBeenCalledExactlyOnceWith('template-1', { name: 'URLを保つ下書き', category: 'general', folderId: null, messageType: 'text', messageContent, expectedVersion: 3, expectedDraftRevision: 2 })
    expect(templatesApi.publish).not.toHaveBeenCalled()
  })

  it('親の保存口でもURL案内だけが切り替わり、店舗APIを呼ばない', async () => {
    const save = vi.fn()
    const parent: TemplateEditHost = { description: '統括のひな形', folders: [], folder: '', onFolderChange: vi.fn(), busy: false, onSave: save, onCancel: vi.fn(), primaryLabel: '親へ保存', initialMessage: { name: '親の下書き', messageType: 'text', messageContent: '元の本文' } }
    await act(async () => { root.render(<TemplateMessageEditor id={null} visual={false} host={parent} />) })
    await flush()
    expect(screen.getByText(hintText).closest('[data-design-part="card"]')).toBeNull()
    type(screen.getByLabelText('本文'), `元の本文 ${url}`)
    await flush()
    expect(screen.getByRole('heading', { name: '本文の中のURL' })).toBeTruthy()
    const check = screen.getByRole('switch', { name: `${url}を短縮して数える（いつもオン）` }) as HTMLButtonElement
    expect(check.getAttribute('aria-checked') === 'true' && check.disabled).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '親へ保存' })) })
    expect(save).toHaveBeenCalledExactlyOnceWith({ kind: 'message', name: '親の下書き', messageType: 'text', messageContent: `元の本文 ${url}` }, true)
    expect(templatesApi.create).not.toHaveBeenCalled()
    expect(templatesApi.update).not.toHaveBeenCalled()
    expect(templatesApi.publish).not.toHaveBeenCalled()
  })
})

describe('V8 テンプレートの公開と送信の違い', () => {
  const note = '公開しても、この操作では友だちに送信しません'

  it('［保存して公開］の手前に、友だちへ送信しない一言を出す', async () => {
    await mount('id=template-1')
    expect(screen.getByRole('button', { name: '保存して公開' })).toBeTruthy()
    expect(screen.getByText(note)).toBeTruthy()
  })

  it('素材（クーポン）でも注記を出す', async () => {
    await mount('kind=coupon&visual=1')
    expect(screen.getByRole('button', { name: '保存して公開' })).toBeTruthy()
    expect(screen.getByText(note)).toBeTruthy()
  })

  it('リッチメッセージでも注記を出す', async () => {
    await mount('kind=rich_message&visual=1')
    expect(screen.queryByText('配信日 10:00')).toBeNull()
    expect(screen.getByText('今日')).toBeTruthy()
    expect(screen.getByRole('button', { name: '保存して公開' })).toBeTruthy()
    expect(screen.getByText(note)).toBeTruthy()
  })

  it('組み込み（host）では出さない', async () => {
    const parent: TemplateEditHost = { description: '統括のひな形', folders: [], folder: '', onFolderChange: vi.fn(), busy: false, onSave: vi.fn(), onCancel: vi.fn(), primaryLabel: '親へ保存', initialMessage: { name: '親の下書き', messageType: 'text', messageContent: '元の本文' } }
    await act(async () => { root.render(<TemplateMessageEditor id={null} visual={false} host={parent} />) })
    await flush()
    expect(screen.queryByText(note)).toBeNull()
  })
})

describe('V8 クーポン・リサーチ：保存のあと', () => {
  it('クーポンは「使われたときに行うこと」、リサーチは「回答フォームとの使い分け」を同じ画面で読める', async () => {
    await mount('kind=coupon&visual=1')
    expect(screen.getByRole('heading', { name: 'クーポンを使ったときに行うこと' })).toBeTruthy()
    act(() => root.unmount())
    root = createRoot(host)
    await mount('kind=research&visual=1')
    expect(screen.getByRole('heading', { name: '回答フォームとの使い分け' })).toBeTruthy()
  })

  it('保存できたら「下書きを保存しました」と知らせ、押しても二度は作らない', async () => {
    let finish!: (value: unknown) => void
    assetsCreate.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    clearToastsForTest()
    const toastHost = document.createElement('div')
    document.body.appendChild(toastHost)
    const toastRoot = createRoot(toastHost)
    await act(async () => { toastRoot.render(<ToastHost />) })
    try {
      await mount('kind=coupon&visual=1')
      const draft = screen.getByRole('button', { name: '下書きを保存' })
      await act(async () => { fireEvent.click(draft) })
      await act(async () => { fireEvent.click(draft) })
      expect((draft as HTMLButtonElement).disabled).toBe(true)
      expect(assetsCreate).toHaveBeenCalledTimes(1)
      await act(async () => { finish({ success: true, data: { id: 'asset-1' } }) })
      await flush()
      expect(toastHost.textContent).toContain('下書きを保存しました')
      expect(assetsPublish).not.toHaveBeenCalled()
      expect(push).toHaveBeenCalledWith('/coupons?highlight=asset-1')
      expect(assetsCreate).toHaveBeenCalledTimes(1)
    } finally {
      act(() => toastRoot.unmount())
      toastHost.remove()
      clearToastsForTest()
    }
  })
})

afterEach(() => { verifiedStaffRole(null) })


describe('クーポンの同じ編集画面と公開の失敗', () => {
  const payload = { title: '昔の券', description: '元の説明', instructions: '元のガイド', startsAt: '2026-01-01T00:00', endsAt: '2027-01-01T00:00', maxUsesPerFriend: 3, oncePerFriend: true, visibility: 'link', imageUrl: 'https://example.com/old.png', imageMediaId: 'media-old', imageMediaKind: 'image', useActions: [{ type: 'tag_add', tagId: 'tag-old', unknown: '保持' }], legacyNote: '保持', folder: '旧名' }
  const asset = { id: 'coupon-old', lineAccountId: 'account-a', kind: 'coupon', name: '昔の管理名', payload, folderId: 'asset-folder-1', publishedVersion: 2, draftRevision: 0 }
  it('クーポンを編集：クーポン名を空にしても押せ、押すと送らずに「保存できません」と赤枠を出してクーポン名へ移る', async () => {
    assetsList.mockResolvedValue({ success: true, data: [asset] })
    await mount('kind=coupon&id=coupon-old')
    type(screen.getByLabelText('クーポン名'), '')
    const primary = screen.getAllByRole('button').find(button => button.getAttribute('data-variant') === 'primary' && /保存/.test(button.textContent ?? '')) as HTMLButtonElement
    expect(primary.disabled).toBe(false)
    await act(async () => { fireEvent.click(primary) })
    await flush()
    expect(assetsUpdate).not.toHaveBeenCalled(); expect(assetsPublish).not.toHaveBeenCalled()
    expect(missingLine()?.textContent).toBe('保存できません。クーポン名を入れてください。')
    expect(screen.getByLabelText('クーポン名').getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('クーポン名')))
  })
  it('一覧からの編集も同じ画面で、旧回数・処理・画像・未知の値を失わず保存する', async () => {
    assetsList.mockResolvedValue({ success: true, data: [asset] })
    assetsUpdate.mockResolvedValue({ success: true, data: { ...asset, draftRevision: 1 } })
    await mount('kind=coupon&id=coupon-old')
    expect(screen.getByRole('heading', { name: 'クーポンを編集する' })).toBeTruthy()
    expect((screen.getByLabelText('使うときの説明') as HTMLTextAreaElement).value).toBe('元のガイド')
    expect(screen.getByRole('button', { name: '1人3回' })).toBeTruthy()
    /* 「クーポン名」1つだけを出す。管理名が別のクーポンは、お客さま向けの名前を出し、保存するとそろう。 */
    expect(screen.queryByLabelText('テンプレート名')).toBeNull()
    expect((screen.getByLabelText('クーポン名') as HTMLInputElement).value).toBe('昔の券')
    type(screen.getByLabelText('クーポン名'), '名前だけ変更')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下書きを保存' })) })
    expect(assetsUpdate).toHaveBeenCalledWith('coupon-old', expect.objectContaining({ name: '名前だけ変更', folderId: 'asset-folder-1', payload: expect.objectContaining({ ...payload, title: '名前だけ変更' }) }))
    expect(assetsUpdate.mock.calls[0][1].payload).not.toHaveProperty('couponType')
    expect(assetsCreate).not.toHaveBeenCalled(); expect(assetsPublish).not.toHaveBeenCalled()
  })
  it('利用ガイドを編集して公開するとLIFF互換の説明にも同じ本文を保存する', async () => {
    assetsList.mockResolvedValue({ success: true, data: [asset] })
    assetsUpdate.mockResolvedValue({ success: true, data: { ...asset, draftRevision: 1 } })
    await mount('kind=coupon&id=coupon-old')
    type(screen.getByLabelText('使うときの説明'), '3,000円以上で利用可')
    /* 公開済みのクーポンは「変更を保存する」。受け取り済みの人の内容は変わらないことを確かめてから保存する。 */
    expect(screen.queryByRole('button', { name: '保存して公開' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
    const confirm = screen.getByRole('dialog', { name: '変更を保存しますか？' })
    expect(confirm.textContent).toContain('受け取り済みの人の内容は変わりません。')
    expect(assetsUpdate).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: '変更を保存する' })) })
    expect(assetsUpdate).toHaveBeenCalledWith('coupon-old', expect.objectContaining({payload:expect.objectContaining({description:'3,000円以上で利用可',instructions:'3,000円以上で利用可',maxUsesPerFriend:3,legacyNote:'保持'})}))
    expect(assetsPublish).toHaveBeenCalledWith('coupon-old', {expectedVersion:2,expectedDraftRevision:1}, expect.any(String))
  })
  it('新規の受け取れる人は文字だけで、抽選が無い数の行は出さない', async () => {
    await mount('kind=coupon&visual=1')
    expect(screen.getByText('友だちだけ')).toBeTruthy()
    expect(screen.queryByRole('button',{name:'友だちだけ'})).toBeNull()
    expect(screen.queryByText('当選した数')).toBeNull()
    expect(screen.getByRole('button',{name:'タグを足す'}).closest('[data-design-part="card"]')).toBeTruthy()
  })
  it('金額2欄の誤りは行の下の1つにまとめ、両方の入力へ説明を結ぶ', async () => {
    assetsList.mockResolvedValue({success:true,data:[{...asset,payload:{...payload,couponType:'discount',discount:{mode:'price',beforeYen:1000,afterYen:500}}}]})
    await mount('kind=coupon&id=coupon-old')
    const before=screen.getByLabelText('割引前の金額'),after=screen.getByLabelText('割引後の金額')
    type(before,'0');await act(async()=>{fireEvent.blur(before)})
    const error=document.getElementById('coupon-benefit-error')!
    expect(error.textContent).toContain('割引前より低い')
    expect(error.closest('[data-form-row]')).toBeNull()
    for(const input of [before,after]){expect(input.getAttribute('aria-invalid')).toBe('true');expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(error.id)}
    type(before,'1000');expect(document.getElementById('coupon-benefit-error')).toBeNull()
    expect(assetsUpdate).not.toHaveBeenCalled()
  })
  it('使用記録時の2種類の処理を同じカードに置き、追加入口は枠付きでそろえる', async()=>{
    await mount('kind=coupon&visual=1')
    const card=screen.getByRole('heading',{name:'クーポンを使ったときに行うこと'}).closest('[data-design-part="card"]')!
    const add=within(card as HTMLElement).getByRole('button',{name:'タグを足す'})
    expect(add.getAttribute('data-variant')).toBe('secondary')
    expect(within(card as HTMLElement).getByRole('button',{name:'行うことを足す'}).getAttribute('data-variant')).toBe('secondary')
    expect(screen.queryByRole('heading',{name:'ボタンを押されたときに行うこと'})).toBeNull()
  })
  it('公開409は下書きを作り直さず同じ確認キーで再試行し、成功前に一覧へ移らない', async () => {
    assetsCreate.mockResolvedValue({ success: true, data: { id: 'asset-1', publishedVersion: 0, draftRevision: 1 } })
    assetsPublish.mockRejectedValueOnce(new ApiError(409, '別の人が変更しました'))
    await mount('kind=coupon&visual=1')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
    expect(push).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('別の人が変更しました')
    const first = assetsPublish.mock.calls[0]
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
    expect(assetsCreate).toHaveBeenCalledTimes(1)
    expect(assetsPublish.mock.calls[1]).toEqual(first)
    expect(push).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog', { name: 'クーポンを公開しました' })).getByRole('button', { name: 'あとで決める' }))
    expect(push).toHaveBeenCalledWith('/coupons?highlight=asset-1')
  })
  it('閲覧のみでは欄と公開操作を残して灰色にし、保存の口を呼ばない', async () => {
    role.value = verifiedStaffRole('viewer')
    await mount('kind=coupon&visual=1')
    expect(screen.getByLabelText('クーポン名')).toBeTruthy()
    expect((screen.getByLabelText('クーポン名').closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    for (const label of ['下書きを保存', '保存して公開']) {
      const button = screen.getByRole('button', { name: label })
      expect(button.getAttribute('aria-disabled') === 'true' || (button as HTMLButtonElement).disabled).toBe(true)
      await act(async () => { fireEvent.click(button) })
    }
    expect(assetsCreate).not.toHaveBeenCalled(); expect(assetsPublish).not.toHaveBeenCalled()
  })
  it('閲覧のみの画像操作は灰色の理由付きで残り、欄は拒否したまま画像を変えない', async () => {
    role.value = verifiedStaffRole('viewer')
    assetsList.mockResolvedValue({success:true,data:[{...asset,payload:{...payload,couponType:'discount',discount:{mode:'price',beforeYen:1000,afterYen:500}}}]})
    await mount('kind=coupon&id=coupon-old')
    for(const name of ['差し替える','削除する','登録メディアから選択する']){
      const button=screen.getByRole('button',{name}) as HTMLButtonElement
      expect(button.disabled).toBe(false)
      expect(button.closest('fieldset[disabled]')).toBeNull()
      expect(button.getAttribute('aria-disabled')).toBe('true')
      fireEvent.focus(button)
      expect(screen.getAllByRole('tooltip').at(-1)?.textContent).toContain('閲覧のみ')
      fireEvent.click(button);fireEvent.keyDown(button,{key:'Enter'});fireEvent.keyDown(button,{key:' '});fireEvent.blur(button)
    }
    expect((screen.getByLabelText('クーポン名').closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    expect((screen.getByLabelText('割引前の金額').closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    expect(screen.queryByLabelText('クーポン画像のURL')).toBeNull()
    expect(screen.getAllByAltText('クーポンの画像').map(image => image.getAttribute('src'))).toEqual(['https://example.com/old.png', 'https://example.com/old.png'])
    expect(assetsUpdate).not.toHaveBeenCalled();expect(assetsCreate).not.toHaveBeenCalled();expect(assetsPublish).not.toHaveBeenCalled()
  })
  it('統括の親へ保存する時も旧payloadを保ち、店の保存口やフォルダを呼ばない', async () => {
    const save = vi.fn().mockResolvedValue(false)
    const parent: TemplateEditHost = { description: '統括の見本', folders: [], folder: '', onFolderChange: vi.fn(), busy: false, onSave: save, onCancel: vi.fn(), initialContent: { kind: 'coupon', name: '親の券', payload } }
    await act(async () => { root.render(<TemplateAssetEditor kind="coupon" host={parent} />) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ kind: 'coupon', payload: expect.objectContaining(payload) }), true)
    expect(assetFoldersList).not.toHaveBeenCalled(); expect(assetsCreate).not.toHaveBeenCalled(); expect(assetsUpdate).not.toHaveBeenCalled()
  })
})

/* 押せる保存：メッセージを作る画面は必須が空でも主保存を押せ、押すと送らずに止める。 */
it('メッセージを作るは必須が空でも主保存を押せ、押すと送らずに「保存できません」と名前・本文の欄を赤くする', async () => {
  await mount('')
  const save = screen.getByRole('button', { name: '保存して公開' }) as HTMLButtonElement
  expect(save.disabled).toBe(false)
  expect(save.getAttribute('aria-description')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => { fireEvent.click(save) })
  await flush()
  expect(templatesApi.create).not.toHaveBeenCalled(); expect(templatesApi.update).not.toHaveBeenCalled(); expect(templatesApi.publish).not.toHaveBeenCalled()
  expect(screen.getByText('保存できません。テンプレート名・本文を入れてください。').getAttribute('role')).toBe('alert')
  expect(document.getElementById('te-name')?.getAttribute('aria-invalid')).toBe('true')
  expect(document.getElementById('te-name-error')?.textContent).toBe('テンプレート名を入力してください。')
  expect(screen.getByText(/2か所直してください/)).toBeTruthy()
  type(document.getElementById('te-name')!, '予約前日のご案内')
  expect(screen.getByText('保存できません。本文を入れてください。')).toBeTruthy()
})

/* 押せる保存を当てた店の画面ごとの確かめ：押せる・押すと送らず「保存できません」と赤枠・最初の欄へ移る。 */
const missingLine = () => document.querySelector('[role="alert"][data-missing-input]')
it('メッセージを編集：名前を空にしても押せ、押すと送らずに「保存できません」と名前の赤枠を出して名前へ移る', async () => {
  templatesApi.get.mockResolvedValue(detail())
  await mount('id=template-1')
  type(document.getElementById('te-name')!, '')
  const save = screen.getByRole('button', { name: '保存して公開' }) as HTMLButtonElement
  expect(save.disabled).toBe(false)
  expect(save.getAttribute('aria-description')).toBeNull()
  await act(async () => { fireEvent.click(save) })
  await flush()
  expect(templatesApi.update).not.toHaveBeenCalled(); expect(templatesApi.publish).not.toHaveBeenCalled()
  expect(missingLine()?.textContent).toBe('保存できません。テンプレート名を入れてください。')
  expect(document.getElementById('te-name')?.getAttribute('aria-invalid')).toBe('true')
  await waitFor(() => expect(document.activeElement).toBe(document.getElementById('te-name')))
})

it.each([
  ['クーポンを作る', 'kind=coupon', 'クーポン名'],
  ['リサーチを作る', 'kind=research', 'テンプレート名'],
])('%s：必須が空でも主保存を押せ、押すと送らずに「保存できません」と足りない欄の赤枠を出して最初の欄へ移る', async (_screen, query, firstLabel) => {
  await mount(query)
  const save = screen.getByRole('button', { name: '保存して公開' }) as HTMLButtonElement
  expect(save.disabled).toBe(false)
  expect(screen.getByRole('button', { name: '下書きを保存' }).hasAttribute('disabled')).toBe(false)
  await act(async () => { fireEvent.click(save) })
  await flush()
  expect(templatesApi.create).not.toHaveBeenCalled(); expect(assetsCreate).not.toHaveBeenCalled(); expect(assetsPublish).not.toHaveBeenCalled()
  expect(missingLine()?.textContent).toMatch(new RegExp(`^保存できません。${firstLabel}`))
  const first = screen.getByLabelText(firstLabel)
  expect(first.getAttribute('aria-invalid')).toBe('true')
  await waitFor(() => expect(document.activeElement).toBe(first))
})

it.each(['rich_message', 'research'])('%s の「保存して公開」は下書き作成後にその版を公開する', async kind => {
  assetsCreate.mockResolvedValue({ success: true, data: { id: 'asset-1', publishedVersion: 0, draftRevision: 1 } })
  await mount(`kind=${kind}&visual=1`)
  if (kind === 'rich_message') pickMedia('https://example.invalid/synthetic.png')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
  await flush()
  expect(assetsCreate).toHaveBeenCalledOnce()
  expect(assetsPublish).toHaveBeenCalledWith('asset-1', { expectedVersion: 0, expectedDraftRevision: 1 }, expect.any(String))
  expect(push).toHaveBeenCalledWith(kind === 'rich_message' ? '/templates?tab=rich_message&highlight=asset-1' : '/templates?highlight=asset-1')
})

it.each(['rich_message', 'research'])('%s の公開失敗後は同じ下書きと受付番号で再試行する', async kind => {
  assetsCreate.mockResolvedValue({ success: true, data: { id: 'asset-1', publishedVersion: 0, draftRevision: 1 } })
  assetsPublish.mockRejectedValueOnce(new Error('通信できませんでした'))
  await mount(`kind=${kind}&visual=1`)
  if (kind === 'rich_message') pickMedia('https://example.invalid/synthetic.png')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
  await flush()
  expect(assetsCreate).toHaveBeenCalledOnce()
  expect(assetsPublish).toHaveBeenCalledOnce()
  expect(push).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存して公開' })) })
  await flush()
  expect(assetsCreate).toHaveBeenCalledOnce()
  expect(assetsPublish).toHaveBeenCalledTimes(2)
  expect(assetsPublish.mock.calls[1]).toEqual(assetsPublish.mock.calls[0])
  expect(push).toHaveBeenCalledWith(kind === 'rich_message' ? '/templates?tab=rich_message&highlight=asset-1' : '/templates?highlight=asset-1')
})

it('利用中メッセージは確認後に版が変わっても確認時の版で公開する', async () => {
  const usedBy = { autoReplies: [], automations: [], scenarioSteps: [{ stepId:'s', scenarioId:'scenario', scenarioName:'ご案内', stepOrder:1 }], reminderSteps: [], richMenuAreas: [], trackedLinks: [] }
  templatesApi.get.mockReset().mockResolvedValueOnce(detail()).mockResolvedValueOnce(detail({ publishedVersion:3, draftRevision:3, usedBy })).mockResolvedValue(detail({ publishedVersion:4, draftRevision:5, usedBy }))
  templatesApi.update.mockResolvedValue({ success:true, data:{ id:'template-1', publishedVersion:3, draftRevision:3 } })
  templatesApi.publish.mockResolvedValue({ success:true, data:{} })
  await mount('id=template-1')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name:'保存して公開' })) })
  await flush()
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name:'この内容を公開しますか？' })).getByRole('button',{name:'公開する'})) })
  expect(templatesApi.publish).toHaveBeenCalledWith('template-1',{expectedVersion:3,expectedDraftRevision:3})
})

it('メッセージ公開の窓を閉じた後は古い確定から公開しない', async () => {
  templatesApi.get.mockResolvedValue(detail({ usedBy:{ autoReplies:[], automations:[], scenarioSteps:[{ stepId:'s', scenarioId:'scenario', scenarioName:'ご案内', stepOrder:1 }], reminderSteps:[], richMenuAreas:[], trackedLinks:[] } }))
  templatesApi.update.mockResolvedValue({ success:true, data:{ id:'template-1', publishedVersion:3, draftRevision:3 } })
  await mount('id=template-1')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name:'保存して公開' })) })
  await flush()
  const dialog = within(screen.getByRole('dialog',{name:'この内容を公開しますか？'}))
  const button = dialog.getByRole('button',{name:'公開する'})
  const key = Object.keys(button).find(item => item.startsWith('__reactProps$'))!
  const held = (button as unknown as Record<string,{onClick:(e:unknown)=>unknown}>)[key].onClick
  await act(async () => { fireEvent.click(dialog.getByRole('button',{name:'キャンセル'})) })
  await act(async () => { await held({defaultPrevented:false,preventDefault(){},stopPropagation(){},currentTarget:button,target:button}) })
  expect(templatesApi.publish).not.toHaveBeenCalled()
})

it('メッセージのフォルダ取得に失敗したら選択を止め、読み直せる', async () => {
  listFolders.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true, data: [{ id: 'f', name: '新しい候補' }] })
  await mount()
  expect(screen.getByText(/フォルダを読み込めませんでした/)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' })) })
  await flush()
  expect(screen.queryByText(/フォルダを読み込めませんでした/)).toBeNull()
  expect((screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement).disabled).toBe(false)
})

it('メッセージのアカウント切替後は古いフォルダ応答を捨てる', async () => {
  let resolve!: (value: unknown) => void
  const old = new Promise(done => { resolve = done })
  listFolders.mockReturnValueOnce(old).mockResolvedValueOnce({ success: true, data: [{ id: 'b', name: '新しい店のフォルダ' }] })
  await mount()
  expect((screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement).disabled).toBe(true)
  account.id = 'account-b'
  await act(async () => { root.render(<TemplateEditV8 />) })
  await flush()
  await act(async () => { resolve({ success: true, data: [{ id: 'a', name: '前の店のフォルダ' }] }) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'フォルダ' })) })
  expect(screen.getByText('新しい店のフォルダ')).toBeTruthy()
  expect(screen.queryByText('前の店のフォルダ')).toBeNull()
})

it('新規メッセージでアカウントを替えたら選んだフォルダを外す', async () => {
  listFolders.mockResolvedValue({ success: true, data: [{ id: 'shared', name: '夏' }] })
  await mount()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'フォルダ' })) })
  await act(async () => { fireEvent.click(screen.getByText('夏')) })
  expect(screen.getByRole('button', { name: 'フォルダ' }).textContent).toContain('夏')
  account.id = 'account-b'
  await act(async () => { root.render(<TemplateEditV8 />) })
  await flush()
  expect((screen.getByRole('button', { name: 'フォルダ' }) as HTMLButtonElement).disabled).toBe(false)
  expect(screen.getByRole('button', { name: 'フォルダ' }).textContent).not.toContain('夏')
})

it('メッセージの本文欄に必須の印が表示される', async () => {
  await mount()
  const bodyLabel = host.querySelector('label[for="te-content"]')
  expect(bodyLabel).not.toBeNull()
  expect(bodyLabel?.textContent).toContain('本文')
  expect(bodyLabel?.parentElement?.querySelector('[data-required-badge]')?.textContent).toBe('必須')
})
