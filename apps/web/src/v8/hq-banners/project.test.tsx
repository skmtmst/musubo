// @vitest-environment happy-dom
import { within } from '@testing-library/react'
import { chooseFavoriteFilter, openFavoriteFilters } from '@/test-utils/favorite-filters'
/*
 * V8 バナー生成・プロジェクトの中（src/v8/hq-banners/project.tsx）の動きの試験。
 * 札と画像のます・アーカイブの確かめ・画像の詳細→ 一覧から外す確かめ・
 * 閲覧のみには取り込む・アーカイブ・生成パネル・星を置かない。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const presets = vi.hoisted(() => vi.fn())
const getProject = vi.hoisted(() => vi.fn())
const updateProject = vi.hoisted(() => vi.fn())
const removeImage = vi.hoisted(() => vi.fn())
const updateImage = vi.hoisted(() => vi.fn())
const createGeneration = vi.hoisted(() => vi.fn())
const getGeneration = vi.hoisted(() => vi.fn())
const runGeneration = vi.hoisted(() => vi.fn())
const listAccounts = vi.hoisted(() => vi.fn())
// AI を使ってよいかはアカウントごとに確かめる。既定はバナーの AI が使える1アカウント。
const getAiFeatures = vi.hoisted(() => vi.fn())
const selectAccount = vi.hoisted(() => vi.fn())
vi.mock('@/contexts/account-context', async original => ({ ...(await original<typeof import('@/contexts/account-context')>()), useAccount: () => ({ setSelectedAccountId: selectAccount }) }))
vi.mock('@/lib/api/helpers/gap3', async (importOriginal: () => Promise<typeof import('@/lib/api/helpers/gap3')>) => ({ ...(await importOriginal()), accountAiFeaturesApi: { get: getAiFeatures } }))
const deliverImage = vi.hoisted(() => vi.fn())
const listFolders = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())
const roleBox = vi.hoisted(() => ({ role: 'owner' as string | null }))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      hqBanners: {
        ...actual.api.hqBanners,
        presets,
        usage: vi.fn(async () => ({ success: false })),
        projects: { ...actual.api.hqBanners.projects, get: getProject, update: updateProject, list: vi.fn(async () => ({ success: true, data: [] })), createGeneration },
        images: { ...actual.api.hqBanners.images, remove: removeImage, deliver: deliverImage, update: updateImage },
        generations: { ...actual.api.hqBanners.generations, get: getGeneration, run: runGeneration },
      },
      lineAccountFolders: { ...actual.api.lineAccountFolders, list: listFolders },
      lineAccounts: { ...actual.api.lineAccounts, list: listAccounts },
    },
  }
})

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams('id=p1'),
}))

vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))

vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useTenantWideAccess: () => roleBox.role === 'owner' || roleBox.role === 'admin', useStaffRole: () => roleBox.role }
})

import HqBannerProjectV8 from './project'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

const PRESET = { key: 'line_rich_message', group: 'line', label: 'リッチメッセージ', note: '', aspectRatio: '1:1', apiSize: '1024x1024', targetWidth: 1040, targetHeight: 1040 }
const generation = {
  id: 'g1', projectId: 'p1', status: 'done', mode: 'banner', presetKey: 'line_rich_message', aspectRatio: '1:1', apiSize: '1024x1024', quality: 'medium',
  textLines: ['秋の新商品、はじまりました'], emphasisLines: [false], baseColor: null, mainColor: '#8B5A2B', subColor: null, accentColor: null,
  personOption: 'without', customPrompt: null, freePrompt: null, finalPrompt: '', engine: 'openai', modelName: 'x', requestedCount: 2, doneCount: 2, failedCount: 0,
  unitsPerImage: 1, errorMessage: null, references: null, createdBy: null, createdAt: '2026-09-30T10:12:00+09:00', startedAt: null, finishedAt: null,
}
const image = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `img-${n}`, projectId: 'p1', generationId: 'g1', sequence: n, source: 'generated', parentImageId: null, isFavorite: false,
  createdBy: null, createdAt: '2026-09-30T10:12:00+09:00',
  media: { id: `m-${n}`, filename: `${n}.png`, mimeType: 'image/png', sizeBytes: 100, width: 1040, height: 1040, url: `https://example.invalid/${n}.png` },
  generation, deliveredAccountIds: [], ...extra,
})

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  roleBox.role = 'owner'
  getGeneration.mockReset();runGeneration.mockReset();createGeneration.mockReset()
  presets.mockResolvedValue({ success: true, data: { presets: [PRESET], maxCount: 4, engineReady: true, usage: { month: { used: 40, limit: 150, remaining: 110 }, today: { used: 6 }, paused: false, pausedReason: null } } })
  getProject.mockResolvedValue({
    success: true,
    data: {
      project: { id: 'p1', name: '秋のキャンペーン', description: '一斉配信の上の写真・10月', isFavorite: false, archivedAt: null, imageCount: 2, runningCount: 0, createdBy: null, createdAt: '2026-09-01T09:00:00+09:00', updatedAt: '2026-09-30T10:00:00+09:00' },
      images: [image(1, { isFavorite: true, deliveredAccountIds: ['a1'] }), image(2)],
      generations: [generation],
    },
  })
  updateProject.mockImplementation(async (_id: string, patch: Record<string, unknown>) => ({ success: true, data: { id: 'p1', name: '秋のキャンペーン', description: null, isFavorite: false, archivedAt: patch.archived ? '2026-10-06T10:00:00+09:00' : null, imageCount: 2, runningCount: 0, createdBy: null, createdAt: '', updatedAt: '' } }))
  removeImage.mockResolvedValue({ success: true, data: null })
  listAccounts.mockResolvedValue({ success: true, data: [{ id: 'ai1', name: '本店', isActive: true, archivedAt: null, folderId: null }] })
  getAiFeatures.mockResolvedValue({ success: true, data: { items: [{ feature: 'banner', enabled: true }] } })
  listFolders.mockResolvedValue({ success: true, data: { folders: [] } })
  deliverImage.mockReset()
  push.mockReset()
  selectAccount.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  delete document.documentElement.dataset.theme
})

/** どの画像もまだ配っていないプロジェクト。 */
const undeliveredProject = async () => {
  const current = await getProject()
  getProject.mockResolvedValue({ ...current, data: { ...current.data, images: [image(1), image(2)] } })
}

async function flush() {
  for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve() })
}

const buttonNamed = (name: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.replace(/\s+/g, '') === name.replace(/\s+/g, ''))

describe('V8 バナー生成・プロジェクトの中（src/v8/hq-banners）の動き', () => {
  it('題・説明・札の数・画像の札が出る', async () => {
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    expect(host.textContent).toContain('秋のキャンペーン')
    await act(async () => { (host.querySelector('button[aria-label$="の説明"]') as HTMLButtonElement)?.click() })
    expect(host.textContent).toContain('一斉配信の上の写真・10月。生成パネルで用途とテキストを決めて生成し')
    expect(within(await openFavoriteFilters()).getByRole('menuitem', { name: 'すべて 2' })).toBeTruthy()
    expect(within(await openFavoriteFilters()).getByRole('menuitem', { name: 'お気に入り 1' })).toBeTruthy()
    expect(within(await openFavoriteFilters()).getByRole('menuitem', { name: '配布済み 1' })).toBeTruthy()
    expect(host.textContent).toContain('リッチメッセージ・1:1')
    // 下の帯のボタンは板 `b1So7a`「生成する（2枚）」＝管理画面 と同じ言葉。
    expect(buttonNamed('生成する（1 枚）') ?? buttonNamed('生成する（4 枚）')).toBeTruthy()
  })

  it('絞り込みで見えている画像だけまとめて選び、画像を押すと詳細へ進む', async () => {
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    expect(buttonNamed('2 枚をアカウントへ配る')).toBeUndefined()
    await chooseFavoriteFilter('お気に入り 1')
    await flush()
    const all = host.querySelector('input[type="checkbox"]') as HTMLInputElement
    act(() => all.click())
    await flush()
    expect(buttonNamed('1 枚をアカウントへ配る')).toBeTruthy()
    expect(host.querySelector('[aria-label="画像 1 を選ぶ"]')?.closest('article')?.dataset.selected).toBe('true')
    await chooseFavoriteFilter('すべて 2')
    await flush()
    expect((host.querySelector('[aria-label="画像 2 を選ぶ"]') as HTMLInputElement).checked).toBe(false)
    expect((host.querySelector('input[type="checkbox"]') as HTMLInputElement).indeterminate).toBe(true)
    act(() => { (host.querySelector('[aria-label="画像 1 を開く"]') as HTMLButtonElement).click() })
    await flush()
    expect(document.body.textContent).toContain('画像の詳細')
  })

  it('配る窓でフォルダを選び、確かめてから配る。途中の失敗があっても残りを配り、失敗分だけやり直す', async () => {
    await undeliveredProject()
    listAccounts.mockResolvedValue({ success: true, data: [
      { id: 'a1', name: '銀座店', folderId: 'f1' },
      { id: 'a2', name: '新宿店', folderId: null },
      { id: 'a3', name: '閉店', archivedAt: '2026-10-01', folderId: 'f1' },
    ] })
    listFolders.mockResolvedValue({ success: true, data: { folders: [{ id: 'f1', name: '東京', color: 'green', displayOrder: 0 }] } })
    deliverImage.mockImplementation(async (id: string) => id === 'img-1'
      ? { success: false, error: '通信できませんでした' }
      : { success: true, data: { image: image(2, { deliveredAccountIds: ['a1'] }), deliveries: [] } })
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    act(() => { (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('2 枚をアカウントへ配る')!.click() })
    await flush()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('アカウントへ配る：秋のキャンペーン（2枚）')
    expect(host.querySelector('h1')?.textContent).not.toContain('アカウントへ配る')
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('選ぶ')
    expect(document.body.textContent).not.toContain('閉店')
    const statusBadge = Array.from(document.querySelectorAll('[data-design-node="xRvDB"]')).find((node) => node.textContent?.includes('2枚中 0枚を配布済み'))
    expect(statusBadge?.getAttribute('data-size')).toBe('compact')
    expect((buttonNamed('選んだ 0 アカウントを確かめる') as HTMLButtonElement).disabled).toBe(true)
    act(() => { (document.querySelector('[aria-label="東京をまとめて選ぶ"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('選んだ 1 アカウントを確かめる')!.click() })
    await flush()
    const dialog = () => document.querySelector('[role="dialog"]')
    expect(dialog()?.textContent).toContain('1 アカウントへ、あわせて 2 枚を配ります')
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('確かめる')
    expect(dialog()?.textContent).toContain('銀座店')
    expect(dialog()?.textContent).toContain('今回配る')
    expect(dialog()?.textContent).toContain('2枚')
    expect(deliverImage).not.toHaveBeenCalled()
    act(() => { buttonNamed('1 アカウントへ配る')!.click() })
    await flush()
    expect(deliverImage.mock.calls).toEqual([['img-1', ['a1']], ['img-2', ['a1']]])
    expect(dialog()?.textContent).toContain('1枚を配りました。1枚を配れませんでした')
    expect(dialog()?.textContent).toContain('失敗')
    deliverImage.mockResolvedValue({ success: true, data: { image: image(1, { deliveredAccountIds: ['a1'] }), deliveries: [] } })
    act(() => { buttonNamed('失敗した 1 アカウントをやり直す')!.click() })
    await flush()
    expect(deliverImage.mock.calls).toEqual([['img-1', ['a1']], ['img-2', ['a1']], ['img-1', ['a1']]])
    expect(dialog()?.textContent).toContain('成功1アカウント失敗0アカウント')
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('結果')
    expect(buttonNamed('失敗した 1 アカウントをやり直す')).toBeUndefined()
    act(() => { (document.querySelector('[role="dialog"] button[aria-label="閉じる"]') as HTMLButtonElement).click() })
    await flush()
    expect(dialog()).toBeNull()
    expect((host.querySelector('[aria-label="画像 1 を選ぶ"]') as HTMLInputElement).checked).toBe(false)
    expect((host.querySelector('[aria-label="画像 2 を選ぶ"]') as HTMLInputElement).checked).toBe(false)
  })

  it('1枚目を配っている間に選択から外した画像は配らず、「一覧にありません」と伝える', async () => {
    await undeliveredProject()
    listAccounts.mockResolvedValue({ success: true, data: [{ id: 'a1', name: '銀座店', folderId: null }] })
    let release!: (value: unknown) => void
    deliverImage.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    act(() => { (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('2 枚をアカウントへ配る')!.click() })
    await flush()
    act(() => { (document.querySelector('[role="dialog"] [aria-label="銀座店"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('選んだ 1 アカウントを確かめる')!.click() })
    await flush()
    act(() => { buttonNamed('1 アカウントへ配る')!.click() })
    await flush()
    expect(deliverImage).toHaveBeenCalledTimes(1)
    act(() => { (host.querySelector('[aria-label="画像 2 を選ぶ"]') as HTMLInputElement).click() })
    await flush()
    await act(async () => { release({ success: true, data: { image: image(1, { deliveredAccountIds: ['a1'] }), deliveries: [] } }) })
    await flush()
    expect(deliverImage.mock.calls).toEqual([['img-1', ['a1']]])
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('1枚は一覧にありません')
  })

  it('失敗した画像は、閉じたあとも選んだままにする', async () => {
    await undeliveredProject()
    listAccounts.mockResolvedValue({ success: true, data: [{ id: 'a1', name: '銀座店', folderId: null }] })
    deliverImage.mockImplementation(async (id: string) => id === 'img-1'
      ? { success: false, error: '通信できませんでした' }
      : { success: true, data: { image: image(2, { deliveredAccountIds: ['a1'] }), deliveries: [] } })
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    act(() => { (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('2 枚をアカウントへ配る')!.click() })
    await flush()
    act(() => { (document.querySelector('[aria-label="銀座店"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('選んだ 1 アカウントを確かめる')!.click() })
    await flush()
    act(() => { buttonNamed('1 アカウントへ配る')!.click() })
    await flush()
    act(() => { buttonNamed('閉じる')!.click() })
    await flush()
    expect((host.querySelector('[aria-label="画像 1 を選ぶ"]') as HTMLInputElement).checked).toBe(true)
    expect((host.querySelector('[aria-label="画像 2 を選ぶ"]') as HTMLInputElement).checked).toBe(false)
  })

  it('配布中は二重送信と閉じる操作を止め、キャンセルと戻るはAPIを呼ばず選択を保つ', async () => {
    listAccounts.mockResolvedValue({ success: true, data: [{ id: 'a1', name: '銀座店', folderId: null }] })
    let finish!: (result: unknown) => void
    deliverImage.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    act(() => { (host.querySelector('[aria-label="画像 2 を選ぶ"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('1 枚をアカウントへ配る')!.click() })
    await flush()
    act(() => { buttonNamed('キャンセル')!.click() })
    await flush()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(deliverImage).not.toHaveBeenCalled()
    expect((host.querySelector('[aria-label="画像 2 を選ぶ"]') as HTMLInputElement).checked).toBe(true)
    act(() => { buttonNamed('1 枚をアカウントへ配る')!.click() })
    await flush()
    act(() => { (document.querySelector('[aria-label="銀座店"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('選んだ 1 アカウントを確かめる')!.click() })
    await flush()
    act(() => { buttonNamed('戻る')!.click() })
    await flush()
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('選ぶ')
    expect(deliverImage).not.toHaveBeenCalled()
    expect((document.querySelector('[aria-label="銀座店"]') as HTMLInputElement).checked).toBe(true)
    act(() => { buttonNamed('選んだ 1 アカウントを確かめる')!.click() })
    await flush()
    const send = buttonNamed('1 アカウントへ配る') as HTMLButtonElement
    act(() => { send.click(); send.click() })
    await flush()
    expect(deliverImage).toHaveBeenCalledTimes(1)
    expect(buttonNamed('戻る')).toBeUndefined()
    expect((buttonNamed('配っています…') as HTMLButtonElement).disabled).toBe(true)
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain('配る')
    await act(async () => finish({ success: true, data: { image: image(2, { deliveredAccountIds: ['a1'] }), deliveries: [] } }))
    await flush()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('1枚を配りました')
  })

  it('配り済みの画像は送らず、確かめる段に枚数の内訳を出す', async () => {
    listAccounts.mockResolvedValue({ success: true, data: [{ id: 'a1', name: '銀座店', folderId: null }] })
    deliverImage.mockResolvedValue({ success: true, data: { image: image(2, { deliveredAccountIds: ['a1'] }), deliveries: [] } })
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    act(() => { (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('2 枚をアカウントへ配る')!.click() })
    await flush()
    expect(document.body.textContent).toContain('2枚中 1枚を配布済み')
    act(() => { (document.querySelector('[aria-label="銀座店"]') as HTMLInputElement).click() })
    await flush()
    act(() => { buttonNamed('選んだ 1 アカウントを確かめる')!.click() })
    await flush()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('1枚（送らない）')
    act(() => { buttonNamed('1 アカウントへ配る')!.click() })
    await flush()
    expect(deliverImage.mock.calls).toEqual([['img-2', ['a1']]])
  })

  it('G-7：プロジェクトの操作から全画像を選んで配る窓を開く', async () => {
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    act(() => { (host.querySelector('[aria-label="プロジェクト「秋のキャンペーン」の操作"]') as HTMLButtonElement).click() })
    await flush()
    act(() => { (Array.from(document.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent === 'このプロジェクトの画像を配る') as HTMLElement).click() })
    await flush()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('アカウントへ配る：秋のキャンペーン（2枚）')
    expect(deliverImage).not.toHaveBeenCalled()
  })

  it('アーカイブは確かめてから行い、一覧へ戻る', async () => {
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    act(() => { buttonNamed('アーカイブ')!.click() })
    await flush()
    expect(document.body.textContent).toContain('「秋のキャンペーン」をアーカイブしますか？')
    const confirm = Array.from(document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')).find((b) => b.textContent?.includes('アーカイブする')) as HTMLButtonElement
    act(() => { confirm.click() })
    await flush()
    expect(updateProject).toHaveBeenCalledWith('p1', { archived: true })
    expect(push).toHaveBeenCalledWith('/hq/banners')
  })

  it('画像を押すと詳細が開き、一覧から外すは確かめの窓だけを出してから外す', async () => {
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    act(() => { (host.querySelector('[aria-label="画像 1 を開く"]') as HTMLButtonElement).click() })
    await flush()
    expect(document.body.textContent).toContain('画像の詳細')
    expect(document.body.textContent).toContain('生成時の条件')
    act(() => { buttonNamed('一覧から外す')!.click() })
    await flush()
    expect(document.body.textContent).toContain('この画像を一覧から外しますか？')
    expect(document.body.textContent).not.toContain('生成時の条件')
    const confirm = Array.from(document.querySelectorAll('[role="alertdialog"] button')).find((b) => b.textContent === '一覧から外す') as HTMLButtonElement
    act(() => { confirm.click() })
    await flush()
    expect(removeImage).toHaveBeenCalledWith('img-1')
  })

  it('閲覧のみには取り込む・アーカイブ・生成パネル・星を置かない', async () => {
    roleBox.role = 'viewer'
    act(() => { root.render(<HqBannerProjectV8 />) })
    await flush()
    expect(host.textContent).toContain('秋のキャンペーン')
    expect(buttonNamed('画像を取り込む')).toBeUndefined()
    expect(host.querySelector('[aria-label="プロジェクト「秋のキャンペーン」の操作"]')).toBeNull()
    expect(buttonNamed('アーカイブ')).toBeUndefined()
    expect(host.querySelector('[aria-label="画像を生成"]')).toBeNull()
    expect(buttonNamed('用途とテキストを設定')).toBeUndefined()
    expect(host.querySelector('[data-has-aside]')).toBeNull()
    expect(host.querySelector('input[type="checkbox"]')).toBeNull()
    expect(host.querySelector('[aria-label="お気に入りにする"]')).toBeNull()
    act(() => { (host.querySelector('[aria-label="画像 1 を開く"]') as HTMLButtonElement).click() })
    await flush()
    expect(document.body.textContent).toContain('画像の詳細')
    expect(buttonNamed('一覧から外す')).toBeUndefined()
    expect(buttonNamed('同じ設定でもう一度生成')).toBeUndefined()
  })

  it('WEB205：作り始める要求が返るまでは、生成するをもう一度押せない', async () => {
    createGeneration.mockImplementation(() => new Promise(() => undefined))
    await act(async () => { root.render(<HqBannerProjectV8 />) })
    await flush()
    const line = document.querySelector('input[aria-label="テキスト 1行目"], textarea[aria-label="テキスト 1行目"]') as HTMLInputElement
    expect(line).toBeTruthy()
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), 'value')!.set!.call(line, '秋の新商品')
      line.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const start = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('生成する（')) as HTMLButtonElement
    await act(async () => { start.click() })
    await act(async () => { start.click() })
    expect(createGeneration).toHaveBeenCalledTimes(1)
    expect(start.disabled).toBe(true)
  })
})

it('WEB206: an open screen polls state and displays server continuation without generating an image itself',async()=>{
 const response=await getProject('p1');response.data.generations=[{...generation,status:'queued',doneCount:0}];
 getProject.mockResolvedValue(response);getGeneration.mockResolvedValue({success:true,data:{...generation,status:'running',doneCount:0}});
 vi.useFakeTimers();
 try{
  act(()=>root.render(<HqBannerProjectV8/>));await flush();
  expect(host.textContent).toContain('閉じても作り続けます');expect(getGeneration).toHaveBeenCalled();expect(runGeneration).not.toHaveBeenCalled();
 }finally{vi.clearAllTimers();vi.useRealTimers()}
});


it('生成の拒否で内部の失敗文を出さず、条件を残して再試行できる', async () => {
  createGeneration.mockReset().mockRejectedValue(new Error('内部の失敗 SELECT * FROM customers'))
  await act(async () => { root.render(<HqBannerProjectV8 />) })
  await flush()
  const line = document.querySelector('input[aria-label="テキスト 1行目"], textarea[aria-label="テキスト 1行目"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), 'value')!.set!.call(line, '秋の新商品')
    line.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const start = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('生成する（')) as HTMLButtonElement
  await act(async () => { start.click() })
  await flush()
  expect(createGeneration).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('生成の開始に失敗しました')
  expect(host.textContent).not.toContain('SELECT * FROM customers')
  expect(line.value).toBe('秋の新商品')
  expect(start.disabled).toBe(false)
})


describe('生成の開始で AI を使うアカウントが無いと断られたとき', () => {
  const startWith = async (error: unknown) => {
    createGeneration.mockReset().mockRejectedValue(error)
    await act(async () => { root.render(<HqBannerProjectV8 />) })
    await flush()
    const line = document.querySelector('input[aria-label="テキスト 1行目"], textarea[aria-label="テキスト 1行目"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), 'value')!.set!.call(line, '秋の新商品')
      line.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const start = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('生成する（')) as HTMLButtonElement
    await act(async () => { start.click() })
    await flush()
    expect(createGeneration).toHaveBeenCalledTimes(1)
  }

  it.each(['account_id_required', 'ACCOUNT_ID_REQUIRED'])('%s では右の欄の「AI を使うアカウント」を案内する', async (code) => {
    await startWith(new ApiError(400, 'LINE公式アカウントを選んでください', code))
    expect(host.textContent).toContain('AIを使うアカウントを選んでください（右の欄のいちばん上「AI を使うアカウント」で選べます）')
    expect(host.textContent).not.toContain('LINE公式アカウントを選んでください')
  })

  it('ほかの 400 の断りは今まで通り共通の言い方', async () => {
    await startWith(new ApiError(400, 'テキストを入れてください', 'text_required'))
    expect(host.textContent).toContain('入力を直してください。テキストを入れてください')
    expect(host.textContent).not.toContain('AIを使うアカウントを選んでください')
  })
})

it('生成設定を畳んでも同じ入力を残し、生成に渡してから条件をクリアできる', async () => {
  createGeneration.mockRejectedValue(new Error('not available'))
  act(() => root.render(<HqBannerProjectV8 />)); await flush()
  const toggle = buttonNamed('用途とテキストを設定')!
  expect(host.querySelector('[data-shared-part="sticky-bar"]')!.closest('[data-has-aside]')).toBeNull()
  const aside = document.getElementById(toggle.getAttribute('aria-controls')!)!
  const line = aside.querySelector('[aria-label="テキスト 1行目"]') as HTMLInputElement
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(aside.dataset.expanded).toBe('true')
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), 'value')!.set!.call(line, '2周年のキャンペーン')
    line.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => toggle.click()); expect(toggle.getAttribute('aria-expanded')).toBe('false')
  act(() => toggle.click()); expect(aside.querySelector('[aria-label="テキスト 1行目"]')).toBe(line)
  expect(line.value).toBe('2周年のキャンペーン')
  act(() => buttonNamed('生成する（1 枚）')!.click()); await flush()
  expect(createGeneration).toHaveBeenCalledWith('p1', expect.objectContaining({ presetKey: PRESET.key, textLines: ['2周年のキャンペーン'], count: 1 }), expect.objectContaining({ accountId: 'ai1' }))
  expect(line.value).toBe('2周年のキャンペーン')
  act(() => buttonNamed('条件をクリア')!.click()); await flush()
  expect(line.value).toBe('')
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
})

it.each(['同じ設定でもう一度生成', '参照画像にする'])('画像の詳細から%sを選ぶと、設定を開いて対象を引き継ぐ', async action => {
  act(() => root.render(<HqBannerProjectV8 />)); await flush()
  expect(buttonNamed('用途とテキストを設定')!.getAttribute('aria-expanded')).toBe('false')
  act(() => (host.querySelector('[aria-label="画像 1 を開く"]') as HTMLButtonElement).click()); await flush()
  act(() => buttonNamed(action)!.click()); await flush()
  expect(buttonNamed('用途とテキストを設定')!.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  if (action === '同じ設定でもう一度生成') expect((host.querySelector('[aria-label="テキスト 1行目"]') as HTMLInputElement).value).toBe(generation.textLines[0])
  else expect(host.querySelector('[aria-label="1を外す"]')).toBeTruthy()
})

it('生成前の条件を変更したらページ移動前に確かめる', async () => {
  act(() => root.render(<HqBannerProjectV8 />)); await flush()
  const line = host.querySelector('[aria-label="テキスト 1行目"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), 'value')!.set!.call(line, '春の企画')
    line.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const link = document.createElement('a'); link.href = '/templates'; document.body.appendChild(link)
  act(() => link.click())
  expect(document.body.textContent).toContain('保存していない変更があります')
  link.remove()
})

it('生成条件と名前を同時に変更して移るときは確認を一つにし、両方を破棄する', async () => {
  act(() => root.render(<HqBannerProjectV8 />)); await flush()
  const line = host.querySelector('[aria-label="テキスト 1行目"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), 'value')!.set!.call(line, '春の企画')
    line.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => buttonNamed('名前と説明を変更する')!.click()); await flush()
  const field = document.querySelector('input[placeholder="例：春の感謝祭 2周年"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, '別の名前')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const link = document.createElement('a'); link.href = '/templates'; document.body.appendChild(link)
  act(() => link.click()); await flush()
  expect(document.querySelectorAll('[role="dialog"][aria-labelledby]').length).toBe(2)
  act(() => buttonNamed('保存せずに移る')!.click()); await flush()
  expect(line.value).toBe('')
  expect(push).toHaveBeenCalledWith('/templates')
  link.remove()
})

it('利用できる店舗がない時は案内から店舗の機能設定を開く', async () => {
  getAiFeatures.mockResolvedValue({ success: true, data: { items: [{ feature: 'banner', enabled: false }] } })
  act(() => { root.render(<HqBannerProjectV8 />) })
  await flush()
  expect(host.textContent).toContain('店舗の 設定 › 機能設定 で、AI の機能の状態を確かめてください。')
  expect(host.textContent).not.toContain('「バナー生成」をオンにしてください')
  const open = buttonNamed('機能設定を開く')
  expect(open).toBeTruthy()
  act(() => { open!.click() })
  expect(selectAccount).toHaveBeenCalledWith('ai1')
  expect(push).toHaveBeenCalledWith('/settings#ai-features')
})

it('有効な店舗が無い時は、使えない理由とアカウント一覧での直し方を出し、オンにする案内は出さない', async () => {
  listAccounts.mockResolvedValue({ success: true, data: [{ id: 'a1', name: '東京店', isActive: false }, { id: 'a2', name: '大阪店', isActive: true, archivedAt: '2026-11-01T00:00:00.000Z' }] })
  act(() => { root.render(<HqBannerProjectV8 />) })
  await flush()
  expect(host.textContent).toContain('停止中でもアーカイブ済みでもない店舗のアカウントだけです（統括が止まっているときも使えません）')
  expect(host.textContent).toContain('アカウント一覧で店舗の状態を確かめ、利用を再開するか、新しい店舗をつないでください。')
  expect(host.textContent).not.toContain('「バナー生成」をオンにしてください')
  expect(host.querySelector('a[href="/hq"]')?.textContent).toContain('アカウント一覧を確認')
  expect(buttonNamed('機能設定を開く')).toBeFalsy()
})

it('入力した生成条件を残して設定へ移る前に確認する', async () => {
  getAiFeatures.mockResolvedValue({ success: true, data: { items: [{ feature: 'banner', enabled: false }] } })
  act(() => root.render(<HqBannerProjectV8 />)); await flush()
  const input = host.querySelector('[aria-label="テキスト 1行目"]') as HTMLInputElement
  await act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, '春の企画'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  act(() => { buttonNamed('機能設定を開く')!.click() }); await flush()
  expect(selectAccount).not.toHaveBeenCalled()
  expect(push).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('入力した内容')
})

it('複数店舗では選ぶまで機能設定へ移らず、選んだ店舗を開く', async () => {
  listAccounts.mockResolvedValue({ success: true, data: [{ id: 'a1', name: '東京店', isActive: true }, { id: 'a2', name: '大阪店', isActive: true }] })
  getAiFeatures.mockResolvedValue({ success: true, data: { items: [{ feature: 'banner', enabled: false }] } })
  act(() => root.render(<HqBannerProjectV8 />)); await flush()
  const accountSelector = document.querySelector('[aria-label="設定する店舗"]')
  expect(accountSelector).toBeTruthy()
  expect(accountSelector?.closest('[data-design-part="notice"]')).toBeNull()
  expect(buttonNamed('機能設定を開く')?.disabled).toBe(true)
  expect(buttonNamed('機能設定を開く')?.getAttribute('aria-description')).toBe('店舗を選んでください')
  expect(buttonNamed('機能設定を開く')?.getAttribute('data-variant')).toBe('secondary')
  act(() => { (document.querySelector('[aria-label="設定する店舗"]') as HTMLButtonElement).click() }); await flush()
  const choice = document.querySelector<HTMLInputElement>('[role=dialog] input[aria-label="大阪店"]')
  expect(choice).toBeTruthy()
  act(() => { choice!.click() }); await flush()
  act(() => { buttonNamed('選択する')!.click() }); await flush()
  act(() => { buttonNamed('機能設定を開く')!.click() }); await flush()
  expect(selectAccount).toHaveBeenCalledWith('a2')
  expect(push).toHaveBeenCalledWith('/settings#ai-features')
})


describe('AI を使うアカウントが未選択で［生成する］を押したとき', () => {
  const twoStores = () => {
    localStorage.removeItem('lh_hq_banner_ai_account')
    listAccounts.mockResolvedValue({ success: true, data: [{ id: 'a1', name: '東京店', isActive: true }, { id: 'a2', name: '大阪店', isActive: true }] })
    getAiFeatures.mockResolvedValue({ success: true, data: { items: [{ feature: 'banner', enabled: true }] } })
  }
  const field = () => document.getElementById('hq-banner-ai-account') as HTMLElement
  const typeLine = async (text: string) => {
    const line = document.querySelector('input[aria-label="テキスト 1行目"], textarea[aria-label="テキスト 1行目"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(line), 'value')!.set!.call(line, text)
      line.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const choose = async (name: string) => {
    act(() => { field().click() }); await flush()
    act(() => { document.querySelector<HTMLInputElement>(`[role=dialog] input[aria-label="${name}"]`)!.click() }); await flush()
    act(() => { buttonNamed('選択する')!.click() }); await flush()
  }
  const nextFrame = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))) })

  it('押せる形のまま。押すと欄を開き、欄へ動いて焦点を置き、赤い枠と1行を出して要求は送らない', async () => {
    twoStores()
    const scrolls: ScrollIntoViewOptions[] = []
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function (options?: boolean | ScrollIntoViewOptions) { if (this.id === 'hq-banner-ai-account') scrolls.push(options as ScrollIntoViewOptions) }
    try {
      act(() => root.render(<HqBannerProjectV8 />)); await flush()
      const toggle = buttonNamed('用途とテキストを設定')!
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      await typeLine('秋の新商品')
      const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('生成する（')) as HTMLButtonElement
      expect(button.disabled).toBe(false)
      expect(button.getAttribute('aria-description')).toBeNull()
      expect(field().getAttribute('aria-invalid')).not.toBe('true')
      await act(async () => { button.click() }); await flush(); await nextFrame()
      expect(createGeneration).not.toHaveBeenCalled()
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(document.activeElement).toBe(field())
      expect(scrolls).toHaveLength(1)
      expect(scrolls[0].block).toBe('center')
      expect(field().getAttribute('aria-invalid')).toBe('true')
      const describedBy = field().getAttribute('aria-describedby')!.split(' ')
      const message = describedBy.map((id) => document.getElementById(id)).find((node) => node?.textContent === 'AIを使うアカウントを選んでください')
      expect(message).toBeTruthy()
      expect(message!.getAttribute('role')).toBe('alert')
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('アカウントを選ぶと赤い枠と1行が消え、選んだアカウントで生成を送る', async () => {
    twoStores()
    createGeneration.mockImplementation(() => new Promise(() => undefined))
    act(() => root.render(<HqBannerProjectV8 />)); await flush()
    await typeLine('秋の新商品')
    const button = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('生成する（')) as HTMLButtonElement
    await act(async () => { button().click() }); await flush(); await nextFrame()
    expect(host.textContent).toContain('AIを使うアカウントを選んでください')
    await choose('大阪店')
    expect(field().getAttribute('aria-invalid')).not.toBe('true')
    expect(host.textContent).not.toContain('AIを使うアカウントを選んでください')
    await act(async () => { button().click() }); await flush()
    expect(createGeneration).toHaveBeenCalledTimes(1)
    expect(createGeneration.mock.calls[0][2]).toEqual({ accountId: 'a2' })
  })

  it('ほかの理由（アーカイブ済み）では未選択でも今まで通り押せない', async () => {
    twoStores()
    const current = await getProject()
    getProject.mockResolvedValue({ ...current, data: { ...current.data, project: { ...current.data.project, archivedAt: '2026-10-06T10:00:00+09:00' } } })
    act(() => root.render(<HqBannerProjectV8 />)); await flush()
    const button = buttonNamed('生成する（1 枚）')
    expect(button === undefined || button.disabled).toBe(true)
    expect(createGeneration).not.toHaveBeenCalled()
  })
})

it('AI設定の確認中・確認失敗でも生成できない理由を示す', async () => {
  let reject!: (error: Error) => void
  getAiFeatures.mockReturnValue(new Promise((_resolve, fail) => { reject = fail }))
  act(() => root.render(<HqBannerProjectV8 />)); await flush()
  const generate = buttonNamed('生成する（1 枚）')!
  expect(generate.getAttribute('aria-description')).toBe('AI を使うアカウントを確認しています')
  await act(async () => { reject(new Error('failed')); await Promise.resolve() }); await flush()
  expect(generate.getAttribute('aria-description')).toBe('AI を使うアカウントを確認できませんでした。ページを再読み込みしてください')
})

it('お気に入りの星ボタンを連続で押しても1回しか更新要求を送らない', async () => {
  let resolveFav!: (value: unknown) => void
  updateImage.mockReset().mockImplementationOnce(() => new Promise((resolve) => { resolveFav = resolve }))
  act(() => root.render(<HqBannerProjectV8 />)); await flush()
  const star = host.querySelector('button[aria-label="お気に入りにする"]') as HTMLButtonElement | null
  expect(star).toBeTruthy()
  await act(async () => { star!.click(); star!.click() })
  expect(updateImage).toHaveBeenCalledTimes(1)
  expect(star!.disabled).toBe(true)
  await act(async () => { resolveFav({ success: true, data: image(2, { isFavorite: true }) }) }); await flush()
})
