// @vitest-environment happy-dom
// @vitest-environment-options { "url": "http://localhost/rich-menus/edit/" }
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RichMenuCreateV8 from '../../../v8/rich-menus/new/create'
import { pickDateTime } from '@/test-utils/rich-menu-editor'

/**
 * ［公開する］［予約する］を押した時に、musuboとLINEの両方で確かめる。
 * 直す所があれば止めて、理由と直す場所を出す。確かめられない時も進まない。
 */

const net = vi.hoisted(() => ({
  validateResult: undefined as unknown,
  group: undefined as unknown,
  schedule: vi.fn(),
  validatePublish: vi.fn(),
}))

const account = { id: 'account-1', name: 'テスト店' }
const group = {
  id: 'g1', accountId: account.id, name: 'メニュー', chatBarText: 'メニュー',
  size: 'large', defaultPageId: 'p1', isDefaultForAll: false, status: 'draft',
  targetingCondition: null, targetingPriority: 0, targetingEnabled: false,
  folderId: null, defaultOpen: true, version: 1, publishingGeneration: 0,
  pages: [{ id: 'p1', orderIndex: 0, name: '1枚目', aliasId: '', lineRichmenuId: null, imageR2Key: 'img', imageContentType: 'image/jpeg', areas: [{ id: 'a1', boundsX: 0, boundsY: 0, boundsWidth: 2500, boundsHeight: 1686, actionType: 'message', actionData: { text: '予約' }, intent: 'text', label: '予約', tagIds: [], scoreChange: null, templateId: null, formId: null, trackedLinkId: null }] }],
}
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccount: account, selectedAccountId: account.id, accounts: [account], loading: false }),
}))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { id: 'owner-1', role: 'owner' } }) },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
      templates: { ...actual.api.templates, list: async () => ({ success: true, data: [] }) },
      forms: { ...actual.api.forms, list: async () => ({ success: true, data: [] }) },
      trackedLinks: { ...actual.api.trackedLinks, list: async () => ({ success: true, data: [] }) },
      richMenuGroups: {
        ...actual.api.richMenuGroups,
        get: async () => ({ success: true, data: net.group }),
        list: async () => ({ success: true, data: [] }),
        previewTargets: async () => ({ success: true, data: null }),
        validatePublish: net.validatePublish,
        schedule: net.schedule,
        update: async () => ({ success: true, data: group }),
      },
    },
  }
})

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function click(label: string) {
  return act(async () => {
    fireEvent.click(screen.getByRole('button', { name: label }))
  })
}

beforeEach(async () => {
  document.documentElement.dataset.theme = 'v8'
  window.history.replaceState(null, '', '/rich-menus/edit?id=g1&step=publish')
  net.schedule.mockReset().mockResolvedValue({ success: true, data: { id: 's1' } })
  net.validatePublish.mockReset().mockImplementation(async () => net.validateResult)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  net.validateResult = {
    success: true,
    data: { checks: [{ key: 'self', ok: true, message: '' }, { key: 'line', ok: true, message: 'LINEに送れる形です。' }] },
  }
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  delete document.documentElement.dataset.theme
})

async function openPublishStep(menu: unknown = group) {
  net.group = menu
  await act(async () => { root.render(<RichMenuCreateV8 editGroupId="g1" />) })
  await flush()
  await screen.findByRole('heading', { name: 'いつ公開するか' })
}
const ng = (key: 'self' | 'line', message: string, formId?: string) => ({ success: true, data: { checks: key === 'self' ? [{ key, ok: false, message, formId }] : [{ key: 'self', ok: true, message: '' }, { key, ok: false, message }] } })
const step = () => container.querySelector('nav[aria-label="リッチメニューを作る手順"] [aria-current="step"]')?.textContent ?? ''

describe('公開する時の確かめ', () => {
  it('開いただけでは確かめず、確認の一覧も出さず、ボタンは初めから押せる', async () => {
    await openPublishStep()
    expect(screen.queryByText('公開の前の確認')).toBeNull()
    expect(screen.queryByRole('button', { name: '見直す' })).toBeNull()
    expect(net.validatePublish).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '公開する' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('押すと一度だけ確かめ、両方通ったら最後の確認の窓を開く', async () => {
    await openPublishStep()
    await click('公開する'); await flush()
    expect(net.validatePublish).toHaveBeenCalledExactlyOnceWith('g1')
    expect(await screen.findByRole('dialog', { name: '公開の確認' })).toBeTruthy()
  })

  it('画像が無ければ止めて、画像を選ぶ手順へ案内する', async () => {
    net.validateResult = ng('self', 'image required')
    await openPublishStep({ ...group, pages: [{ ...group.pages[0], imageR2Key: null }] })
    await click('公開する'); await flush()
    expect((await screen.findByRole('alert')).textContent).toContain('まだ公開できません。画像がありません。')
    expect(screen.queryByRole('dialog', { name: '公開の確認' })).toBeNull()
    await click('画像を選ぶ'); await flush()
    expect(step()).toContain('形と画像')
    expect(screen.queryByRole('button', { name: '画像を選ぶ' })).toBeNull()
  })

  it('動きの無い面があれば止めて、その面へ案内する', async () => {
    net.validateResult = ng('self', 'area')
    await openPublishStep({ ...group, pages: [{ ...group.pages[0], areas: [{ ...group.pages[0].areas[0], actionData: { text: '' } }] }] })
    await click('公開する'); await flush()
    expect((await screen.findByRole('alert')).textContent).toContain('動きが未設定です')
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'ボタンの動きを設定する' })[0]) }); await flush()
    expect(step()).toContain('ボタンの動き')
  })

  it('LINEに送れない所があれば、LINEの理由を出して止める', async () => {
    net.validateResult = ng('line', 'ページ「1枚目」にLINEへ送れない所があります。')
    await openPublishStep()
    await click('公開する'); await flush()
    expect((await screen.findByRole('alert')).textContent).toContain('ページ「1枚目」にLINEへ送れない所があります。')
    expect(screen.queryByRole('dialog', { name: '公開の確認' })).toBeNull()
    await click('ボタンの動きを見直す'); await flush()
    expect(step()).toContain('ボタンの動き')
  })

  it('LINE側の障害や接続の切れは、内容を直すようには案内しない', async () => {
    net.validateResult = ng('line', 'LINE validateRichMenu failed: 401 Unauthorized')
    await openPublishStep()
    await click('公開する'); await flush()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('LINEに確かめられませんでした。')
    expect(alert.textContent).not.toContain('401')
    expect(screen.getByRole('link', { name: 'LINEアカウントを開く' }).getAttribute('href')).toBe('/accounts')
    expect(screen.queryByRole('dialog', { name: '公開の確認' })).toBeNull()
  })

  it('ボタンの先のページが未公開なら、どのページかをそのまま出す', async () => {
    net.validateResult = ng('self', 'ボタンの先のページ「アクセス」がまだ公開されていません。', 'f-access')
    await openPublishStep({ ...group, pages: [{ ...group.pages[0], areas: [{ ...group.pages[0].areas[0], actionData: { text: '予約' }, actionValue: '予約' }] }] })
    await click('公開する'); await flush()
    expect((await screen.findByRole('alert')).textContent).toContain('「アクセス」がまだ公開されていません。')
    expect(screen.getByRole('link', { name: 'フォームを開く' }).getAttribute('href')).toBe('/form-submissions/edit?id=f-access')
  })

  it('もう一度押すと前の理由を消し、確かめている間は二重に送らない', async () => {
    net.validateResult = ng('line', 'LINEが画像を受け取れませんでした。')
    await openPublishStep()
    await click('公開する'); await flush()
    await screen.findByRole('alert')
    let finish: (value: unknown) => void = () => {}
    net.validatePublish.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    await click('公開する')
    expect(screen.queryByRole('alert')).toBeNull()
    const button = screen.getByRole('button', { name: /確かめています/ }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    await act(async () => { fireEvent.click(button) })
    expect(net.validatePublish).toHaveBeenCalledTimes(2)
    await act(async () => { finish({ success: true, data: { checks: [{ key: 'self', ok: true, message: '' }, { key: 'line', ok: true, message: '' }] } }) }); await flush()
    expect(await screen.findByRole('dialog', { name: '公開の確認' })).toBeTruthy()
  })

  it.each([
    ['通信が切れた', async () => { throw new TypeError('down') }],
    ['LINEの結果が返らない', async () => ({ success: true, data: { checks: [{ key: 'self', ok: true, message: '' }] } })],
  ])('%s時は、確かめられなかったと伝えて進まない', async (_label, respond) => {
    net.validatePublish.mockImplementation(respond)
    await openPublishStep()
    await click('公開する'); await flush()
    expect((await screen.findByRole('alert')).textContent).toContain('公開できる形か確かめられませんでした。')
    expect(screen.queryByRole('dialog', { name: '公開の確認' })).toBeNull()
  })

  it('予約も、確かめが通るまで受け付けない', async () => {
    net.validateResult = ng('line', 'LINEが画像を受け取れませんでした。')
    await openPublishStep()
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /日時を決めて公開する/ })) })
    await pickDateTime('公開を始める日時', '2027-10-01T10:00')
    await click('予約する'); await flush()
    expect((await screen.findByRole('alert')).textContent).toContain('まだ予約できません。')
    expect(net.schedule).not.toHaveBeenCalled()
    net.validateResult = { success: true, data: { checks: [{ key: 'self', ok: true, message: '' }, { key: 'line', ok: true, message: '' }] } }
    await click('予約する'); await flush()
    await waitFor(() => expect(net.schedule).toHaveBeenCalledOnce())
  })
})
