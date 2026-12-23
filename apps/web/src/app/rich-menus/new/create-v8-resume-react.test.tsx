import { getPageAction, querySupplementaryPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
/*
 * ★V8 リッチメニューを作る：`?id=<下書き>&step=buttons` で作りかけの下書きを開き直す（板 ・）。
 * - 下書きを読んで手順②（ボタンの動き）の面の一覧を出す
 * - 手順①は済み、③④は未着手のまま（開き直しただけで全部済みにしない）
 * - 読めなければ理由を出す
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: ACCOUNT, loading: false }),
}))
// 画像の読み込みと描き直し（canvas）はブラウザ頼みなので、決まった大きさの画像として扱う。
vi.mock('@/v8/rich-menus/new/image-crop-encode', () => ({
  ImageCropError: class extends Error { reason = '' },
  loadSourceImage: vi.fn(async () => ({ naturalWidth: 2500, naturalHeight: 1686 })),
  renderCroppedImage: vi.fn(async (_img: unknown, _rect: unknown, _dims: unknown, source: { name: string; type: string }) => ({
    file: new File(['cropped'], source.name, { type: source.type }),
    softened: false,
  })),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/rich-menus/new',
}))

const ACCOUNT = { id: 'acc-1', name: '店舗A' }

import RichMenuCreateV8 from '../../../v8/rich-menus/new/create'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const area = (id: string, label: string, x: number, uri: string) => ({
  id, boundsX: x, boundsY: 0, boundsWidth: 833, boundsHeight: 843, actionType: 'uri',
  actionData: uri ? { uri } : {}, intent: 'url', label, tagIds: [], scoreChange: null,
  templateId: null, formId: null, trackedLinkId: null,
})
const GROUP = {
  id: 'rmg-x', accountId: 'acc-1', name: '通常メニュー（会員向け）', chatBarText: 'メニュー', size: 'large',
  isDefaultForAll: true, status: 'draft', targetingPriority: 1, targetingEnabled: false, targetingCondition: null,
  folderId: null, displayOrder: 1, version: 1, defaultPageId: 'p-top',
  pages: [
    { id: 'p-top', orderIndex: 0, name: 'トップ', aliasId: 'a-top', lineRichmenuId: null, imageR2Key: null, imageContentType: null,
      areas: [area('a-1', '予約する', 0, 'https://nen.example/booking'), area('a-2', '会員証', 833, '')] },
    { id: 'p-tab', orderIndex: 1, name: 'タブA：予約', aliasId: 'a-tab', lineRichmenuId: null, imageR2Key: null, imageContentType: null, areas: [] },
  ],
}

let host: HTMLDivElement
let root: Root
let groupStatus = 200
let readonlyMode: 'owner' | 'readonly' | 'unknown' = 'owner'

function stubFetch() {
  let saved = GROUP
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
    const path = new URL(String(url), 'http://localhost').pathname
    if (path === '/api/staff/me') return { ok: true, status: 200, json: async () => readonlyMode === 'unknown' ? ({ success: false, error: 'role unavailable' }) : ({ success: true, data: { id: 'owner-1', role: 'owner', readOnly: readonlyMode === 'readonly' } }) }
    if (path === '/api/rich-menu-groups/rmg-x') {
      if (init?.method === 'PATCH') saved = { ...saved, ...JSON.parse(String(init.body)) }
      return groupStatus === 200
        ? { ok: true, status: 200, json: async () => ({ success: true, data: saved }) }
        : { ok: false, status: groupStatus, json: async () => ({ success: false, error: 'not found' }) }
    }
    if (path === '/api/rich-menu-groups') {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { items: [], total: 0, page: 1, limit: 200 } }) }
    }
    return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) }
  }))
}

async function settle() {
  for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

describe('作りかけの下書きを ?id= で開き直す', () => {
  beforeEach(() => {
    groupStatus = 200
    readonlyMode = 'owner'
    window.history.replaceState(null, '', '/rich-menus/new?id=rmg-x&step=buttons')
    stubFetch()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('店でも案Aの形を選ぶと、A・Bに対応する2面の座標を作成APIへ送る', async () => {
    window.history.replaceState(null, '', '/rich-menus/new')
    type CreatedInput = { pages: Array<{ areas: Array<{ boundsY: number; boundsHeight: number }> }> }
    let input: CreatedInput | null = null
    const original = fetch
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
      const path = new URL(String(url), 'http://localhost').pathname
      if (path === '/api/rich-menu-groups' && init?.method === 'POST') {
        input = JSON.parse(String(init.body))
        return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'rmg-x', pages: [{ id: 'p-top' }] } }) }
      }
      if (path === '/api/rich-menu-groups/rmg-x' && input) {
        const created: CreatedInput = input
        return { ok: true, status: 200, json: async () => ({ success: true, data: { ...GROUP, pages: [{ ...GROUP.pages[0], areas: created.pages[0].areas.map((area: object, index: number) => ({ ...area, id: `area-${index}` })) }] } }) }
      }
      return original(url as RequestInfo, init)
    }))
    await act(async () => { root.render(<RichMenuCreateV8 />) })
    await settle()
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: '1面（面 A）' })) })
    await act(async () => { fireEvent.keyDown(screen.getByRole('radio', { name: '1面（面 A）' }), { key: 'ArrowRight' }) })
    expect((screen.getByRole('radio', { name: '上下2面（面 A・B）' }) as HTMLInputElement).checked).toBe(true)
    await act(async () => { fireEvent.change(screen.getByLabelText('メニュー名（友だちには見えません）'), { target: { value: '店の2面メニュー' } }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '次へ：ボタンの動き' })) })
    await settle()
    expect(input).not.toBeNull()
    const created = input as unknown as CreatedInput
    expect(created.pages[0].areas.map((area) => [area.boundsY, area.boundsHeight])).toEqual([[0, 843], [843, 843]])
    expect(screen.getAllByRole('button', { name: /^[12]番目のボタン、動きは/ })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /^3番目のボタン、/ })).toBeNull()
  })

  it('店：①でタブを2つにすると名前の欄と画像の枠がタブの数だけ出て、作った後に各ページへ画像を上げる', async () => {
    window.history.replaceState(null, '', '/rich-menus/new')
    type CreatedInput = { pages: Array<{ name: string }> }
    let input: CreatedInput | null = null
    const uploads: string[] = []
    const original = fetch
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
      const path = new URL(String(url), 'http://localhost').pathname
      if (path === '/api/rich-menu-groups' && init?.method === 'POST') {
        input = JSON.parse(String(init.body))
        return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'rmg-x', pages: [{ id: 'p-top' }, { id: 'p-tab' }] } }) }
      }
      if (/\/pages\/[^/]+\/image$/.test(path)) {
        uploads.push(path)
        return { ok: true, status: 200, json: async () => ({ success: true, data: { imageR2Key: `k-${uploads.length}`, imageContentType: 'image/png' } }) }
      }
      if (path === '/api/rich-menu-groups/rmg-x' && input) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: GROUP }) }
      }
      return original(url as RequestInfo, init)
    }))
    await act(async () => { root.render(<RichMenuCreateV8 />) })
    await settle()
    expect(screen.queryByLabelText('タブ1の名前（トーク画面のタブに出ます）')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2つ' })) })
    expect(screen.getByRole('heading', { name: '画像（タブごとに1枚）' })).toBeTruthy()
    await act(async () => { fireEvent.change(screen.getByLabelText('タブ1の名前（トーク画面のタブに出ます）'), { target: { value: '予約' } }) })
    await act(async () => { fireEvent.change(screen.getByLabelText('タブ2の名前（トーク画面のタブに出ます）'), { target: { value: '会員' } }) })
    const URLs = globalThis.URL as unknown as { createObjectURL?: unknown; revokeObjectURL?: unknown }
    URLs.createObjectURL = () => 'blob:local'
    URLs.revokeObjectURL = () => {}
    for (const index of [1, 2]) {
      await act(async () => {
        fireEvent.change(screen.getByLabelText(`タブ${index}の画像を追加（ファイル）`), { target: { files: [new File(['png'], `t${index}.png`, { type: 'image/png' })] } })
      })
      await settle()
      // 入れた画像は、使う範囲を選んでから枠に入る。
      expect(screen.getByText(`タブ${index}「${index === 1 ? '予約' : '会員'}」：使う範囲を選ぶ`)).toBeTruthy()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'この範囲で使う' })) })
      await settle()
    }
    expect(screen.getByRole('group', { name: 'タブ2の画像を追加' }).querySelector('img')).not.toBeNull()
    await act(async () => { fireEvent.change(screen.getByLabelText('メニュー名（友だちには見えません）'), { target: { value: 'タブのメニュー' } }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '次へ：ボタンの動き' })) })
    await settle()
    expect((input as unknown as CreatedInput).pages.map((page) => page.name)).toEqual(['予約', '会員'])
    expect(uploads).toEqual(['/api/rich-menu-groups/rmg-x/pages/p-top/image', '/api/rich-menu-groups/rmg-x/pages/p-tab/image'])
  })

  it('手順②に下書きのページと面を出し、①だけ済みにする', async () => {
    await act(async () => { root.render(<RichMenuCreateV8 />) })
    await settle()
    const text = host.textContent ?? ''
    expect(text).toContain('直すタブ')
    expect(text).not.toContain('ページを足す')
    expect(text).toContain('タブA：予約')
    const rows = Array.from(host.querySelectorAll('button[aria-pressed]')).map((b) => b.textContent ?? '')
    expect(rows.some((t) => t.includes('予約する') && t.includes('URLを開く'))).toBe(true)
    expect(rows.some((t) => t.includes('会員証') && t.includes('未設定'))).toBe(true)
    // ①は戻れる（済み）、③④はまだ押せない（未着手）。
    expect(host.querySelector('button[aria-label="形と画像に戻る"]')).not.toBeNull()
    expect(Array.from(host.querySelectorAll('button')).some((b) => (b.getAttribute('aria-label') ?? '').includes('誰に出すか'))).toBe(false)
  })

  it('公開前に全ページの不足を示し、該当する面へ戻れる', async () => {
    window.history.replaceState(null, '', '/rich-menus/new?id=rmg-x&step=publish')
    await act(async () => { root.render(<RichMenuCreateV8 />) })
    await settle()
    expect(screen.getByRole('heading', { name: '確かめる' })).toBeTruthy()
    expect(screen.getAllByText('トップ', { exact: true }).length).toBeGreaterThan(0)
    expect(screen.getAllByText('タブA：予約', { exact: true }).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: '公開に要るもの' })).toBeTruthy()
    expect(screen.getByText('トップ：面 B の動きが未設定')).toBeTruthy()
    expect(screen.getByText('タブA：予約：面が未設定')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'ボタンの動きを設定する' })[0]) })
    await settle()
    expect(screen.getByRole('heading', { name: '面 B「会員証」の動き' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '公開に要るもの' })).toBeNull()
  })

  it('出す相手を決めずに保存しても、メニューの内容を保つ', async () => {
    window.history.replaceState(null, '', '/rich-menus/new?id=rmg-x&step=audience')
    await act(async () => { root.render(<RichMenuCreateV8 />) })
    await settle()
    const unset = screen.getByRole('radio', { name: /決めない/ }) as HTMLInputElement
    await act(async () => { fireEvent.click(unset) })
    expect(unset.checked).toBe(true)
    await act(async () => { fireEvent.click(getPageAction({ name: '下書きを保存', exact: true })) })
    await waitFor(() => {
      const writes = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')
      expect(writes).toHaveLength(1)
      expect(JSON.parse(String(writes[0][1]?.body))).toMatchObject({ isDefaultForAll: false, targetingEnabled: false })
    })
    expect(host.textContent).toContain('このメニューはLINEへの登録だけです')
    expect(host.textContent).toContain('通常メニュー（会員向け）')
  })

  it('下書きが読めなければ理由を出す', async () => {
    groupStatus = 404
    await act(async () => { root.render(<RichMenuCreateV8 />) })
    await settle()
    expect(host.textContent).toContain('作りかけの下書きを開けませんでした')
  })
  it('WEB287：保存待ち中は名前と文言を編集できない', async () => {
    window.history.replaceState(null, '', '/rich-menus/new?id=rmg-x&step=shape')
    const original = vi.mocked(fetch).getMockImplementation()!
    let release!: (v: unknown) => void
    vi.mocked(fetch).mockImplementation((input, init) => init?.method === 'PATCH' ? new Promise(resolve => { release = resolve as never }) : original(input, init))
    await act(async () => root.render(<RichMenuCreateV8 />)); await settle()
    const name = host.querySelector('#rm-name') as HTMLInputElement
    expect(name).toBeTruthy()
    await act(async () => fireEvent.change(name, { target: { value: '直した名前' } }))
    const save = ([...host.querySelectorAll('button')].find(button => button.textContent?.trim() === '下書きを保存') ?? querySupplementaryPageAction('下書きを保存'))!
    await act(async () => fireEvent.click(save)); await settle()
    expect(typeof release).toBe('function')
    expect(name.closest('fieldset[disabled]')).not.toBeNull()
    await act(async () => release({ ok: false, status: 500, json: async () => ({ success: false, error: 'down' }) }))
    await settle(); expect(name.closest('fieldset[disabled]')).toBeNull()
    expect(name.value).toBe('直した名前')
  })

  for (const mode of ['readonly', 'unknown'] as const) it(`${mode}では編集と保存を置かず戻る道を残す`, async () => {
    readonlyMode = mode
    window.history.replaceState(null, '', '/rich-menus/new')
    await act(async () => { root.render(<RichMenuCreateV8 />) })
    await settle()
    expect(screen.getByRole('link', { name: '一覧へ戻る' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '下書きを保存', exact: true })).toBeNull()
    expect(screen.queryByLabelText('メニュー名（友だちには見えません）')).toBeNull()
  })

})
