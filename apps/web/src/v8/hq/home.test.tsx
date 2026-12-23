// @vitest-environment happy-dom
import { chooseFavoriteFilter } from '@/test-utils/favorite-filters'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { attentionFixture } from '@/test-utils/hq-attention-fixture'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { flushListUrlState } from '@/components/shared/list-url-state'
/*
 * V8 統括のアカウント（src/v8/hq/home.tsx）の動きの試験。
 * LINE ID の @ を二重にしない、要確認のカードに引っかかった確認の言葉を出す（全文は title）、
 * 閲覧のみには接続確認の更新を送らない。
 * 「入る」は押すと引き継ぎの状態を確かめ、終わっていれば店へ進み、
 * 未完了・確認失敗なら登録時と同じ進捗画面へ戻す。
 */
import React, { act } from 'react'
import { queryByRole } from '@testing-library/react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const heldFolderConfirm = vi.hoisted(() => ({ current: null as null | (() => unknown) }))
vi.mock('@/components/shared/confirm-dialog', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/shared/confirm-dialog')>()
  return { ...actual, default: (props: React.ComponentProps<typeof actual.default>) => {
    if (props.open && props.description.startsWith('中のアカウント') && props.onConfirm) heldFolderConfirm.current = props.onConfirm
    return <actual.default {...props} />
  } }
})
const attention = vi.hoisted(() => vi.fn())
const accountFolders = vi.hoisted(() => vi.fn())
const removeAccountFolder = vi.hoisted(() => vi.fn(async () => ({ success: true, data: null })))
const folderOrder = vi.hoisted(() => ({ swap: vi.fn(), update: vi.fn(), toast: vi.fn() }))
vi.mock('@/components/shared/toast', async (original) => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: folderOrder.toast }))
const accounts = vi.hoisted(() => vi.fn())
const checkConnection = vi.hoisted(() => vi.fn())
const importState = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())
const select = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const restoreApi = vi.hoisted(() => vi.fn())
const restoreCallbacks = vi.hoisted(() => ({ card: [] as Array<() => void>, table: [] as Array<() => void> }))

vi.mock('@/lib/api/helpers/styles', () => ({ hqStyleApi: { attention } }))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchApi: checkConnection,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: accounts, accountEntry: importState, restore: restoreApi },
      lineAccountFolders: { ...actual.api.lineAccountFolders, list: accountFolders, remove: removeAccountFolder, swapOrder: folderOrder.swap, update: folderOrder.update },
      tenants: { ...actual.api.tenants, me: vi.fn(async () => ({ success: true, data: { name: '然 -NEN-' } })) },
    },
  }
})
vi.mock('@/components/shared/button', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/shared/button')>()
  return { ...actual, AccountActionButton: (props: React.ComponentProps<typeof actual.AccountActionButton>) => {
    if (props.action === 'restore' && props.onClick) {
      const click = props.onClick
      restoreCallbacks.card.push(() => click({} as React.MouseEvent<HTMLButtonElement>))
    }
    return <actual.AccountActionButton {...props} />
  } }
})
vi.mock('@/components/shared/row-actions', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/shared/row-actions')>()
  return { ...actual, RowMenu: (props: React.ComponentProps<typeof actual.RowMenu>) => {
    const restore = props.items.find(item => item.id === 'restore')?.onSelect
    if (restore) restoreCallbacks.table.push(restore)
    return <actual.RowMenu {...props} />
  } }
})
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/hq/platform-notices', () => ({ default: () => null }))
vi.mock('@/lib/staff-role', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffRole: () => role.value }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [], setSelectedAccountId: select, refreshAccounts: async () => {} }),
}))

import HqHomeV8 from './home'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const warnedAccount = {
  id: 'acc-1', revision: 1, channelId: '2000000001', name: '然 -NEN- TEST', displayName: '然 -NEN- TEST',
  basicId: '@273ytrca', isActive: true, country: null, role: null, displayOrder: 0, archivedAt: null, tags: [],
  stats: { friendCount: 3, activeScenarios: 0, messagesThisMonth: 0, staffCount: 1 },
  connection: {
    status: 'warn', checkedAt: new Date().toISOString(), tokenExpired: false,
    issues: [{
      kind: 'webhook_endpoint', result: 'mismatched', expectedUrl: 'https://stg-api.musubo.jp/webhook',
      registeredUrl: 'https://old.example.test/webhook', webhookActive: true, httpStatus: 200,
    }],
  },
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  accountFolders.mockResolvedValue({ success: true, data: { folders: [], total: 0, unclassifiedCount: 0 } })
  attention.mockReset()
  attention.mockResolvedValue({ success: true, data: { items: [{ accountId: 'acc-1', counts: { connections: 2, unhandledChats: 5, pendingBookings: 0, unpaid: 0, stoppedDeliveries: 0 } }] } })
  accounts.mockResolvedValue({ success: true, data: [warnedAccount] })
  checkConnection.mockReset()
  checkConnection.mockResolvedValue({ success: true, data: {} })
  importState.mockReset()
  importState.mockResolvedValue({ success: true, data: { destination: 'dashboard', canResume: false } })
  push.mockReset()
  select.mockReset()
  role.value = 'owner'
})

afterEach(() => {
  act(() => root.unmount())
  flushListUrlState()
  window.history.replaceState(null, '', '/hq')
  container.remove()
  verifiedStaffRole(null)
})

async function render() {
  verifiedStaffRole(role.value)
  await act(async () => { root.render(<HqHomeV8 />) })
  await act(async () => { await Promise.resolve() })
}

it('閉じた統括アカウントフォルダの古い確定は削除しない', async () => {
  removeAccountFolder.mockClear()
  accountFolders.mockResolvedValue({ success: true, data: { folders: [{ id: 'folder-a', name: '確認用フォルダ', displayOrder: 0, color: null, itemCount: 1 }], total: 1, unclassifiedCount: 0 } })
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="フォルダ「確認用フォルダ」の操作"]')!.click() })
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.trim() === '削除する')!.click() })
  const held = heldFolderConfirm.current!
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(el => el.textContent?.trim() === 'キャンセル')!.click() })
  await act(async () => { await held() })
  expect(removeAccountFolder).not.toHaveBeenCalled()
})

it('統括アカウントのフォルダ削除前に環境と対象の不確実さを示す', async () => {
  accountFolders.mockResolvedValue({ success: true, data: { folders: [{ id: 'folder-a', name: '確認用フォルダ', displayOrder: 0, color: null, itemCount: 1 }], total: 1, unclassifiedCount: 0 } })
  await render()
  const action = container.querySelector<HTMLButtonElement>('[aria-label="フォルダ「確認用フォルダ」の操作"]')!
  await act(async () => { action.click() })
  const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.trim() === '削除する')!
  await act(async () => { remove.click() })
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('環境')
  expect(dialog.textContent).toContain('未分類へ移るアカウントの名前を確認できません')
})

it('表の対応が要る件数は同じアカウントの全種類の合計を表示する', async () => {
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  const row = container.querySelector('tbody tr')!
  expect(row.children[3].textContent).toContain('6 件')
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="カード"]')!.click() })
})

it('接続はアカウント1件、他は口の件数として合計する', async () => {
  attention.mockResolvedValue({ success: true, data: { items: [attentionFixture] } })
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).toContain('12 件')
})

it('接続が要確認なら点検が0件でも1アカウントとして数える', async () => {
  attention.mockResolvedValue({ success: true, data: { items: [{ ...attentionFixture, counts: { unhandledChats: 0, pendingBookings: 0, unpaid: 0, connections: 0, stoppedDeliveries: 0 } }] } })
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).toContain('1 件')
})

it('対応が要る数に欠けた種類がある場合は合計を不明にする', async () => {
  attention.mockResolvedValue({ success: true, data: { items: [{ accountId: 'acc-1', counts: { connections: 2 } }] } })
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).not.toContain('2 件')
})

it('対応一覧の取得失敗は 0 件とせず不明を示す', async () => {
  attention.mockRejectedValue(new Error('offline'))
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).not.toContain('0 件')
  expect(container.textContent).toContain('対応件数：表示できませんでした')
  expect(container.textContent).not.toContain('機能設定')
  attention.mockResolvedValue({ success: true, data: { items: [{ accountId: 'acc-1', counts: { unhandledChats: 1, pendingBookings: 0, unpaid: 0, connections: 0, stoppedDeliveries: 0 } }] } })
  await act(async () => { [...container.querySelectorAll('button')].find(button => button.textContent === 'もう一度読み込む')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).toContain('2 件')
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="カード"]')!.click() })
})

it('対応件数が権限不足なら役割に応じた案内を出し再試行しない', async () => {
  attention.mockRejectedValue({ status: 403 })
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.textContent).toContain('権限や対象範囲を確認してください')
  expect(container.textContent).not.toContain('統括の管理者に頼んでください')
  expect([...container.querySelectorAll('button')].some(button => button.textContent === 'もう一度読み込む')).toBe(false)
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="カード"]')!.click() })
})

it('staff の対応件数403では統括の管理者への案内を出す', async () => {
  role.value = 'staff'
  verifiedStaffRole('staff')
  attention.mockRejectedValue({ status: 403 })
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.textContent).toContain('統括の管理者に頼んでください')
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="カード"]')!.click() })
})

it('対応一覧に対象アカウントが無い場合は別店舗の件数を表示しない', async () => {
  attention.mockResolvedValue({ success: true, data: { items: [{ accountId: 'another', counts: { unhandledChats: 9, pendingBookings: 0, unpaid: 0, connections: 0, stoppedDeliveries: 0 } }] } })
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  const count = container.querySelector('tbody tr')!.children[3].textContent
  expect(count).not.toContain('9 件')
  expect(count).not.toContain('0 件')
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="カード"]')!.click() })
})

it('接続情報を更新したら対応件数も取り直す', async () => {
  accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { ...warnedAccount.connection, checkedAt: null } }] })
  attention.mockResolvedValueOnce({ success: true, data: { items: [{ accountId: 'acc-1', counts: { unhandledChats: 0, pendingBookings: 0, unpaid: 0, connections: 1, stoppedDeliveries: 0 } }] } })
    .mockResolvedValue({ success: true, data: { items: [{ accountId: 'acc-1', counts: { unhandledChats: 0, pendingBookings: 0, unpaid: 0, connections: 0, stoppedDeliveries: 0 } }] } })
  await render()
  await act(async () => { await Promise.resolve() })
  expect(attention.mock.calls.length).toBeGreaterThanOrEqual(2)
  expect(attention).toHaveBeenLastCalledWith({ cache: 'reload' })
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).toContain('1 件')
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="カード"]')!.click() })
})

it('更新中に古い対応件数が届いても表示しない', async () => {
  accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { ...warnedAccount.connection, checkedAt: null } }] })
  let resolveOld!: (value: unknown) => void
  let resolveUpdate!: (value: unknown) => void
  attention.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
    .mockResolvedValue({ success: true, data: { items: [{ accountId: 'acc-1', counts: { unhandledChats: 0, pendingBookings: 0, unpaid: 0, connections: 0, stoppedDeliveries: 0 } }] } })
  checkConnection.mockImplementationOnce(() => new Promise(resolve => { resolveUpdate = resolve }))
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  await act(async () => { resolveOld({ success: true, data: { items: [{ accountId: 'acc-1', counts: { unhandledChats: 9, pendingBookings: 0, unpaid: 0, connections: 0, stoppedDeliveries: 0 } }] } }) })
  expect(container.querySelector('tbody tr')!.children[3].textContent).toBe('—')
  await act(async () => { resolveUpdate({ success: true }) })
  expect(container.querySelector('tbody tr')!.children[3].textContent).toContain('1 件')
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="カード"]')!.click() })
})

describe('統括のアカウント', () => {
  it('カードの入口は短い「入る」にし、読み上げにはアカウント名を残す', async () => {
    await render()
    const enter = container.querySelector('button[aria-label="然 -NEN- TEST へ入る"]')!
    expect(enter.textContent).toBe('入る')
  })
  it('LINE ID の @ を二重にしない', async () => {
    await render()
    const card = container.querySelector('article')!
    expect(card.textContent).toContain('@273ytrca')
    expect(card.textContent).not.toContain('@@')
  })

  it('要確認のカードは、引っかかった確認の言葉を出し、全文を title に持つ', async () => {
    await render()
    const card = container.querySelector('article')!
    const reason = card.querySelector('[title*="old.example.test"]')
    expect(reason?.textContent).toContain('Webhook の URL がこの環境と違います')
    const band = reason!.closest('[data-design-part="notice"]')!
    expect(band.closest('article')).toBe(card)
    expect(card.querySelector('dl')!.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(band.compareDocumentPosition(card.querySelector('button[aria-label$="へ入る"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(band.querySelector('[data-notice-dot]')).toBeTruthy()
    expect(card.textContent).not.toContain('LINE ID・接続状態を確かめてください')
    expect([...card.querySelectorAll('button')].some((button) => button.textContent === '更新する')).toBe(false)
  })

  it('正常のカードには理由の帯を出さない', async () => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { status: 'ok', issues: [] } }] })
    await render()
    expect(container.querySelector('article [data-design-part="notice"]')).toBeNull()
  })

  it('期限切れのカードは知らせ1つにまとめ、素の期限の文字を出さない', async () => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, tokenExpiry: { status: 'expired', label: 'トークンの期限が切れています' } }] })
    await render()
    const card = container.querySelector('article')!
    const notices = card.querySelectorAll('[data-design-part="notice"]')
    expect(notices).toHaveLength(1)
    expect(notices[0].textContent).toContain('LINE のトークンの期限が切れています')
    expect(notices[0].textContent).toContain('ほかに接続の確認事項が1件')
    expect(card.querySelector('[title="トークンの期限が切れています"]')).toBeNull()
  })

  it('自動取り替え未完了だけのカードも同じ形の知らせを1つ出す', async () => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { status: 'ok', issues: [] }, tokenExpiry: { status: 'expiring', label: 'LINE のトークンを自動で取り替えられていません。アカウントの資格情報を確かめてください' } }] })
    await render()
    const card = container.querySelector('article')!
    const notices = card.querySelectorAll('[data-design-part="notice"]')
    expect(notices).toHaveLength(1)
    expect(notices[0].textContent).toContain('LINE のトークンを自動で取り替えられていません')
    expect(card.querySelector('[title="トークンの期限が近づいています"]')).toBeNull()
  })

  it('一覧の上の期限の行は共通の知らせで出す', async () => {
    accounts.mockResolvedValue({ success: true, data: [
      { ...warnedAccount, tokenExpiry: { status: 'expired', label: 'トークンの期限が切れています' } },
      { ...warnedAccount, id: 'acc-2', name: '二号店', displayName: '二号店', connection: { status: 'ok', issues: [] }, tokenExpiry: { status: 'expiring', label: 'LINE のトークンを自動で取り替えられていません。アカウントの資格情報を確かめてください' } },
    ] })
    await render()
    const bands = [...container.querySelectorAll('[data-design-part="notice"]')]
      .filter((band) => !band.closest('article'))
    expect(bands).toHaveLength(1)
    expect(bands[0].textContent).toContain('期限切れ 1 件・自動取り替え未完了 1 件')
    expect(bands[0].textContent).toContain('表示中のLINE接続の期限（接続に問題とは別の数え方）')
  })

  it('検索・よく使う絞り込み・表示の切り替え・並び・件数を共通の1行の道具の段にそろえ、期限の知らせは下に置き、既定値・URL・選択中の印を保つ', async () => {
    accounts.mockResolvedValue({ success: true, data: [
      { ...warnedAccount, tokenExpiry: { status: 'expired', label: 'トークンの期限が切れています' } },
      { ...warnedAccount, id: 'acc-2', name: '二号店', displayName: '二号店', connection: { status: 'ok', issues: [] } },
    ] })
    await render()

    const toolbars = [...container.querySelectorAll<HTMLElement>('[data-list-toolbar]')]
    expect(toolbars).toHaveLength(1)
    const toolbar = toolbars[0]
    expect(toolbar.getAttribute('data-shared-part')).toBe('list-toolbar')
    expect(toolbar.getAttribute('data-toolbar-layout')).toBe('band')
    expect(toolbar.hasAttribute('data-toolbar-single-row')).toBe(true)
    expect(container.querySelector('[data-toolbar-layout="stacked"]')).toBeNull()

    const search = toolbar.querySelector<HTMLInputElement>('input[placeholder="名前・LINE ID・フォルダで探す"]')!
    const favoriteTrigger = toolbar.querySelector<HTMLButtonElement>('button[aria-label^="よく使う絞り込み"]')!
    const viewSwitch = toolbar.querySelector<HTMLElement>('[role="group"][aria-label="表示の切り替え"]')!
    const sortButton = toolbar.querySelector<HTMLButtonElement>('button[aria-label="アカウントの並び順"]')!
    const sizeButton = toolbar.querySelector<HTMLButtonElement>('button[aria-label="アカウントの表示件数"]')!
    expect(search).toBeTruthy()
    expect(favoriteTrigger).toBeTruthy()
    expect(viewSwitch).toBeTruthy()
    expect(sortButton.textContent).toContain('友だち順')
    expect(sizeButton.textContent).toMatch(/20\s*件表示/)
    expect(toolbar.querySelector('button[aria-label="カード"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(favoriteTrigger.hasAttribute('data-filter-active')).toBe(false)

    const ordered = [search, favoriteTrigger, viewSwitch, sortButton, sizeButton]
    for (let index = 1; index < ordered.length; index++) {
      expect(ordered[index - 1].compareDocumentPosition(ordered[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }

    const notice = [...container.querySelectorAll<HTMLElement>('[data-design-part="notice"]')]
      .find((band) => !band.closest('article'))!
    expect(toolbar.contains(notice)).toBe(false)
    expect(toolbar.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await chooseFavoriteFilter(/^要確認/)
    expect(favoriteTrigger.getAttribute('data-filter-active')).toBe('true')
    expect(container.querySelectorAll('article')).toHaveLength(1)

    await chooseFavoriteFilter(/^すべて/)
    expect(favoriteTrigger.hasAttribute('data-filter-active')).toBe(false)
    expect(container.querySelectorAll('article')).toHaveLength(2)

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '二号店')
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 350))
      toolbar.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click()
    })
    flushListUrlState()
    const params = new URLSearchParams(window.location.search)
    expect(params.get('q')).toBe('二号店')
    expect(params.get('view')).toBe('table')
  })

  it('期限の案内は検索結果とアーカイブの一覧に合わせる', async () => {
    accounts.mockResolvedValue({ success: true, data: [
      { ...warnedAccount, tokenExpiry: { status: 'expired', label: '期限切れ' } },
      { ...warnedAccount, id: 'acc-2', name: '二号店', displayName: '二号店', tokenExpiry: { status: 'expiring', label: '自動取り替え未完了' } },
      { ...warnedAccount, id: 'acc-3', archivedAt: '2026-10-01', tokenExpiry: { status: 'expired', label: '期限切れ' } },
    ] })
    await render()
    const search = container.querySelector<HTMLInputElement>('input[placeholder="名前・LINE ID・フォルダで探す"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '二号店')
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    expect(container.textContent).toContain('自動取り替え未完了 1 件')
    expect(container.textContent).not.toContain('期限切れ 1 件')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '')
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    await chooseFavoriteFilter(/^アーカイブ/)
    expect(container.textContent).not.toContain('期限切れ 1 件')
    expect(container.textContent).not.toContain('自動取り替え未完了 1 件')
  })

  it('表の LINE 接続は状態の札に期限の札を添え、素の期限の文字を出さない', async () => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, tokenExpiry: { status: 'expired', label: 'トークンの期限が切れています' } }] })
    await render()
    const table = container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!
    await act(async () => { table.click() })
    const row = container.querySelector('tbody tr')!
    expect(row.textContent).toContain('期限切れ')
    expect(row.textContent).not.toContain('トークンの期限が切れています')
    window.history.replaceState(null, '', '/hq')
  })

  it('フォルダに入っていないカードでは未分類の次に数を読み、正常ならそのまま操作へ進める', async () => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { status: 'ok', issues: [] } }] })
    await render()
    const card = container.querySelector('article')!
    const stats = card.querySelector('dl')!
    const category = card.querySelector('[data-tag-overflow]')
    expect(category).not.toBeNull()
    expect(category?.querySelector('[aria-label="フォルダ：未分類"]')?.textContent).toBe('未分類')
    expect(stats.previousElementSibling).toBe(category)
    expect(stats.nextElementSibling).toBeNull()
    expect(card.querySelector('button[aria-label$="へ入る"]')).not.toBeNull()
  })

  it('フォルダありはフォルダ名、フォルダなしと存在しないフォルダは未分類を出し、左の列の未分類数と一致する', async () => {
    accountFolders.mockResolvedValue({
      success: true,
      data: {
        folders: [{ id: 'f-setagaya', name: '世田谷', displayOrder: 0, color: '#22c55e', itemCount: 1 }],
        total: 3,
        unclassifiedCount: 2,
      },
    })
    accounts.mockResolvedValue({
      success: true,
      data: [
        { ...warnedAccount, id: 'acc-filed', name: '世田谷店', displayName: '世田谷店', folderId: 'f-setagaya', connection: { status: 'ok', issues: [] } },
        { ...warnedAccount, id: 'acc-unfiled', name: '未所属店', displayName: '未所属店', folderId: null, connection: { status: 'ok', issues: [] } },
        { ...warnedAccount, id: 'acc-deleted-folder', name: '旧フォルダ店', displayName: '旧フォルダ店', folderId: 'f-removed', connection: { status: 'ok', issues: [] } },
        { ...warnedAccount, id: 'acc-archived', name: '保管店', displayName: '保管店', folderId: null, archivedAt: '2026-10-01', connection: { status: 'ok', issues: [] } },
      ],
    })
    await render()

    const cards = [...container.querySelectorAll('article')]
    expect(cards).toHaveLength(3)
    const filedCard = cards.find((card) => card.getAttribute('aria-label') === '世田谷店')!
    expect(filedCard.querySelector('[data-tag-overflow] [aria-label="フォルダ：世田谷"]')?.textContent).toBe('世田谷')
    expect(filedCard.querySelector('[data-tag-overflow] [aria-label="フォルダ：未分類"]')).toBeNull()
    expect(filedCard.querySelector('[data-folder-dot]')).toBeNull()
    expect((filedCard.querySelector('[data-icon-label][aria-label="フォルダ：世田谷"]') as HTMLElement).style.getPropertyValue('--icon-label-color')).toBe('#22c55e')

    const unfiledCards = cards.filter((card) => card.querySelector('[data-tag-overflow] [aria-label="フォルダ：未分類"]')?.textContent === '未分類')
    expect(unfiledCards.map((card) => card.getAttribute('aria-label')).sort()).toEqual(['旧フォルダ店', '未所属店'])
    for (const card of unfiledCards) {
      expect(card.querySelector('[data-tag-overflow] [aria-label="フォルダ：未分類"] svg')).not.toBeNull()
    }

    const unfiledNavButton = [...container.querySelectorAll<HTMLButtonElement>('aside[aria-label="フォルダ"] button[data-folder-select]')]
      .find((button) => button.getAttribute('title') === '未分類')!
    expect(unfiledNavButton).toBeTruthy()
    const navUnfiledCount = Number(unfiledNavButton.querySelector('span:last-child')?.textContent?.trim())
    expect(navUnfiledCount).toBe(unfiledCards.length)

    await act(async () => { unfiledNavButton.click() })
    expect(container.querySelectorAll('article')).toHaveLength(navUnfiledCount)
  })

  it('フォルダ一覧が未取得または失敗の間はフォルダID付きカードに未分類を出さず段の空きを保つ', async () => {
    accountFolders.mockRejectedValue(new Error('folders unavailable'))
    accounts.mockResolvedValue({
      success: true,
      data: [
        { ...warnedAccount, id: 'acc-filed', name: '世田谷店', displayName: '世田谷店', folderId: 'f-setagaya', tags: [], connection: { status: 'ok', issues: [] } },
        { ...warnedAccount, id: 'acc-filed-tagged', name: '渋谷店', displayName: '渋谷店', folderId: 'f-shibuya', tags: [{ id: 't1', name: 'VIP', color: '#22c55e' }], connection: { status: 'ok', issues: [] } },
        { ...warnedAccount, id: 'acc-unfiled', name: '未所属店', displayName: '未所属店', folderId: null, tags: [], connection: { status: 'ok', issues: [] } },
      ],
    })
    await render()

    const cards = [...container.querySelectorAll('article')]
    expect(cards).toHaveLength(3)

    const filedCard = cards.find((card) => card.getAttribute('aria-label') === '世田谷店')!
    expect(filedCard.querySelector('[data-icon-label][aria-label="フォルダ：未分類"]')).toBeNull()
    expect(filedCard.textContent).not.toContain('未分類')
    expect(filedCard.querySelector('[data-folder-placeholder]')).not.toBeNull()
    expect(filedCard.querySelector('dl')?.previousElementSibling).toBe(filedCard.querySelector('[data-folder-placeholder]'))

    const filedTaggedCard = cards.find((card) => card.getAttribute('aria-label') === '渋谷店')!
    expect(filedTaggedCard.querySelector('[data-icon-label][aria-label="フォルダ：未分類"]')).toBeNull()
    expect(filedTaggedCard.textContent).not.toContain('未分類')
    expect(filedTaggedCard.querySelector('[data-folder-placeholder]')).toBeNull()
    expect(filedTaggedCard.querySelector('[data-tag-overflow]')?.textContent).toContain('VIP')

    const unfiledCard = cards.find((card) => card.getAttribute('aria-label') === '未所属店')!
    expect(unfiledCard.querySelector('[data-tag-overflow] [aria-label="フォルダ：未分類"]')?.textContent).toBe('未分類')

    const unfiledNavButton = [...container.querySelectorAll<HTMLButtonElement>('aside[aria-label="フォルダ"] button[data-folder-select]')]
      .find((button) => button.getAttribute('title') === '未分類')!
    const navUnfiledCount = Number(unfiledNavButton.querySelector('span:last-child')?.textContent?.trim())
    expect(navUnfiledCount).toBe(1)
  })

  it('「入る」を押すと引き継ぎの状態を確かめ、終わっていればそのアカウントを覚えて店へ進む', async () => {
    await render()
    const enter = container.querySelector<HTMLButtonElement>('button[aria-label="然 -NEN- TEST へ入る"]')!
    await act(async () => { enter.click() })
    await act(async () => { await Promise.resolve() })
    expect(importState).toHaveBeenCalledWith('acc-1')
    expect(select).toHaveBeenCalledWith('acc-1')
    expect(push).toHaveBeenCalledTimes(1)
    expect(push.mock.calls[0][0]).toBe('/')
  })

  it('引き継ぎ中は店舗を選択せず登録時と同じ進捗画面へ戻す', async () => {
    importState.mockResolvedValue({ success: true, data: { destination: 'handover', canResume: false } })
    await render()
    const enter = container.querySelector<HTMLButtonElement>('button[aria-label="然 -NEN- TEST へ入る"]')!
    await act(async () => { enter.click() })
    await act(async () => { await Promise.resolve() })
    expect(importState).toHaveBeenCalledWith('acc-1')
    expect(push).toHaveBeenCalledWith('/accounts/new/handover?accountId=acc-1')
    expect(select).not.toHaveBeenCalled()
  })

  it.each([
    ['registration', '/accounts/new?resume=acc-1'],
    ['billing', '/hq/billing/line-addition?accountId=acc-1'],
  ])('登録中のカードは%sの現在の段へ向かう', async (destination, href) => {
    importState.mockResolvedValue({ success: true, data: { destination, canResume: destination === 'registration' } })
    await render()
    const enter = container.querySelector<HTMLButtonElement>('button[aria-label="然 -NEN- TEST へ入る"]')!
    await act(async () => { enter.click() })
    expect(importState).toHaveBeenCalledExactlyOnceWith('acc-1')
    expect(push).toHaveBeenCalledExactlyOnceWith(href)
    expect(select).not.toHaveBeenCalled()
  })

  it('引き継ぎ状態を読めないときも進捗画面へ戻し、次は止まらない', async () => {
    importState.mockRejectedValueOnce(new Error('worker unavailable'))
    await render()
    const enter = container.querySelector<HTMLButtonElement>('button[aria-label="然 -NEN- TEST へ入る"]')!
    await act(async () => { enter.click() })
    await act(async () => { await Promise.resolve() })
    expect(push).toHaveBeenCalledWith('/accounts/new/handover?accountId=acc-1')
    expect(select).not.toHaveBeenCalled()
    importState.mockResolvedValue({ success: true, data: { destination: 'dashboard', canResume: false } })
    await act(async () => { enter.click() })
    await act(async () => { await Promise.resolve() })
    expect(select).toHaveBeenCalledWith('acc-1')
  })

  it('閲覧のみでも引き継ぎが終わっていれば入れる（状態の確認は読み取りだけ）', async () => {
    role.value = 'viewer'
    await render()
    const enter = container.querySelector<HTMLButtonElement>('button[aria-label="然 -NEN- TEST へ入る"]')!
    await act(async () => { enter.click() })
    await act(async () => { await Promise.resolve() })
    expect(importState).toHaveBeenCalledWith('acc-1')
    expect(select).toHaveBeenCalledWith('acc-1')
  })

  it('古い接続だけを自動で1回確認し、失敗したアカウント名を伝える', async () => {
    const stale = { ...warnedAccount, id: 'acc-2', name: '二号店', displayName: '二号店', connection: { ...warnedAccount.connection, checkedAt: new Date(Date.now() - 6 * 60 * 60_000).toISOString() } }
    accounts.mockResolvedValue({ success: true, data: [warnedAccount, stale, { ...stale, id: 'archived', archivedAt: '2026-10-01' }] })
    checkConnection.mockRejectedValueOnce(new Error('network'))
    await render()
    expect(checkConnection).toHaveBeenCalledTimes(1)
    expect(checkConnection).toHaveBeenCalledWith('/api/line-accounts/acc-2/connection-checks', expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedRevision: 1 }) }))
    expect(container.textContent).toContain('二号店の接続情報を更新できませんでした。')
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
    expect(checkConnection).toHaveBeenCalledTimes(1)
  })

  it('自動確認して正常になったカードの警告は再読込の結果に合わせて消す', async () => {
    accounts.mockResolvedValueOnce({ success: true, data: [{ ...warnedAccount, connection: { ...warnedAccount.connection, checkedAt: null } }] })
      .mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { status: 'ok', checkedAt: new Date().toISOString(), issues: [] } }] })
    await render()
    expect(checkConnection).toHaveBeenCalledTimes(1)
    expect(container.querySelector('article [data-design-part="notice"]')).toBeNull()
    expect(container.querySelector('article')!.textContent).toContain('正常')
  })

  it('閲覧のみでは古い接続でも変更せず、更新ボタンを置かない', async () => {
    role.value = 'viewer'
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { ...warnedAccount.connection, checkedAt: null } }] })
    await render()
    expect(checkConnection).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('閲覧のみ')
    expect([...container.querySelectorAll('button')].some(button => ['更新する', '全部を更新'].includes(button.textContent ?? ''))).toBe(false)
  })

  it.each([null, 'invalid'])('確認日時が%sなら自動確認を1回行い、読み直しても繰り返さない', async checkedAt => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { ...warnedAccount.connection, checkedAt } }] })
    await render()
    expect(checkConnection).toHaveBeenCalledTimes(1)
    expect(checkConnection).toHaveBeenCalledWith('/api/line-accounts/acc-1/connection-checks', expect.objectContaining({ headers: { 'Idempotency-Key': expect.stringMatching(/^hq-check-acc-1-/) } }))
  })

  it('閲覧での代理ログインではオーナーでも接続確認を送らない', async () => {
    rememberSessionSnapshot({ impersonation: { id: 'check-read', tenantId: 'fixture-tenant', mode: 'read', piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' })
    try {
      accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { ...warnedAccount.connection, checkedAt: null } }] })
      await render()
      expect(checkConnection).not.toHaveBeenCalled()
    } finally { forgetSessionSnapshot() }
  })

  it('無受信でも接続が正常ならカードと接続に問題の数を増やさない', async () => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { ...warnedAccount.connection, status: 'ok', issues: [{ kind: 'webhook_silence', result: 'failed', expectedUrl: null, registeredUrl: null, webhookActive: null, httpStatus: null }] } }] })
    await render()
    expect(container.querySelector('article [data-design-part="notice"]')).toBeNull()
    const problem = [...container.querySelectorAll('[data-kpi-strip] > *')].find(el => el.textContent?.includes('接続に問題'))!
    expect(problem.querySelector('[data-kpi-number]')?.textContent).toBe('0')
  })

  it.each([
    { status: 'warn', issues: [{ kind: 'bot_info', result: 'failed', expectedUrl: null, registeredUrl: null, webhookActive: null, httpStatus: null }] },
    { status: 'unknown', issues: [] },
    { status: undefined, issues: [] },
  ])('前回が問い合わせ失敗・未確認なら日時が新しくても開くたび1回だけ確かめる：%j', async connection => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { ...connection, checkedAt: new Date().toISOString() } }] })
    await render()
    expect(checkConnection).toHaveBeenCalledTimes(1)
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
    expect(checkConnection).toHaveBeenCalledTimes(1)
    await act(async () => { root.unmount() })
    root = createRoot(container)
    await render()
    expect(checkConnection).toHaveBeenCalledTimes(2)
  })

  it('HTTP応答でトークンが無効と分かった直後は再確認を繰り返さない', async () => {
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, connection: { status: 'warn', checkedAt: new Date().toISOString(), issues: [{ kind: 'bot_info', result: 'failed', expectedUrl: null, registeredUrl: null, webhookActive: null, httpStatus: 401 }] } }] })
    await render()
    expect(checkConnection).not.toHaveBeenCalled()
  })

  it('新しい確認の記録があれば接続確認を送らない', async () => {
    await render()
    expect(checkConnection).not.toHaveBeenCalled()
  })
  it.each(['owner', 'admin', 'viewer'])('アカウントの用途文から権限を推測せず、現在の人%sで設定の入口を決める', async viewerRole => {
    role.value = viewerRole
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, role: '本店の配信に使う', connection: { status: 'ok', issues: [] } }] })
    await render()
    expect(container.querySelector('button[aria-label$="の設定"]') !== null).toBe(viewerRole !== 'viewer')
  })



  it('接続に問題の数の行には「対応が要るものへ」を置かず、要確認・未確認の札から接続の絞り込みへ進める', async () => {
    await render()
    expect([...container.querySelectorAll('a')].some((anchor) => anchor.textContent?.includes('対応が要るものへ'))).toBe(false)
    const badge = container.querySelector<HTMLButtonElement>('[data-kpi-action-slot] button[aria-label^="接続に問題："]')!
    expect(badge.textContent).toMatch(/要確認|未確認/)
    act(() => badge.click())
    expect(push).toHaveBeenCalledWith('/hq/attention?kind=connections')
  })

  it('閲覧のみでも所属とタグを読め、権限者を含む補足の全文へ届く', async () => {
    role.value = 'viewer'
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, folderId: 'area', folder: { name: '渋谷エリア', color: '#0088ff' }, tags: [{ id: 'main', name: '本店', color: '#0088ff' }], stats: { ...warnedAccount.stats, staffCount: 4 } }] })
    await render()
    const card = container.querySelector('article')!
    expect(card.querySelector('[aria-label="フォルダ：渋谷エリア"]')).not.toBeNull()
    expect(card.querySelector('[aria-label="タグ「本店」"]')).not.toBeNull()
    expect(card.textContent).toContain('権限者 4 人')
    expect([...card.querySelectorAll('button')].some(button => button.textContent === '設定')).toBe(false)
  })
})

it('フォルダがタグにも返っても札は一つで、アーカイブの詳細には矢印を出さない', async () => {
  accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, archivedAt: '2026-10-01', folderId: 'area', folder: { name: '渋谷エリア', color: '#0088ff' }, tags: [{ id: 'same', name: '渋谷エリア', color: '#0088ff' }, { id: 'other', name: '本店' }] }] })
  await render()
  await chooseFavoriteFilter(/^アーカイブ/)
  const card = container.querySelector('article')!
  const labels = [...card.querySelectorAll('[data-icon-label], [role="group"]')].filter(el => !el.closest('[aria-hidden="true"]') && el.textContent === '渋谷エリア')
  expect(labels).toHaveLength(1)
  const edit = [...card.querySelectorAll('button')].find(el => el.textContent === '登録内容を編集')!
  expect(edit).toBeTruthy()
  expect(edit.querySelectorAll('svg')).toHaveLength(1)
  expect([...card.querySelectorAll('button')].some(el => el.textContent === '詳細')).toBe(false)
  expect([...card.querySelectorAll('button')].find(el => el.textContent === '戻す')?.querySelector('svg')).not.toBeNull()
})


it.each([
  { archived: true, friends: 0, expected: '—' },
  { archived: true, friends: 5, expected: '5' },
  { archived: true, friends: undefined, expected: '—' },
  { archived: false, friends: 0, expected: '0' },
])('友だち数をカードと表で同じ基準にする：$archived / $friends', async ({ archived, friends, expected }) => {
  accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, archivedAt: archived ? '2026-10-01' : null, stats: { ...warnedAccount.stats, friendCount: friends } }] })
  await render()
  if (archived) {
    await chooseFavoriteFilter(/^アーカイブ/)
  }
  const card = container.querySelector('article')!
  const friendLabel = [...card.querySelectorAll('dt')].find(el => el.textContent === '友だち')!
  expect(friendLabel.nextElementSibling?.textContent).toBe(expected)
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.querySelectorAll('tbody tr td')[4]?.textContent).toBe(expected)
})

it.each([
  { staffCount: undefined, label: '権限者 —' },
  { staffCount: 0, label: '権限者 0 人' },
])('権限者数の未取得と本当の0人をカードと表で分ける：$label', async ({ staffCount, label }) => {
  window.history.replaceState(null, '', '/hq')
  accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, stats: { ...warnedAccount.stats, staffCount } }] })
  await render()
  const card = container.querySelector('article')!
  expect(card.textContent).toContain(label)
  expect(card.querySelector('[title*="権限者"]')?.getAttribute('title')).toContain(label)
  if (staffCount === undefined) expect(card.textContent).not.toContain('権限者 0 人')
  const table = container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!
  await act(async () => { table.click() })
  const row = container.querySelector('tbody tr')!
  expect(row.textContent).toContain(label)
  expect(row.querySelector('[title*="権限者"]')?.getAttribute('title')).toContain(label)
})


describe('アーカイブから戻す入口の権限表示', () => {
  beforeEach(() => {
    restoreCallbacks.card.length = 0
    restoreCallbacks.table.length = 0
    restoreApi.mockReset()
    accounts.mockResolvedValue({ success: true, data: [{ ...warnedAccount, name: '架空の保管店', displayName: '架空の保管店', archivedAt: '2026-10-01', connection: { status: 'ok', issues: [] } }] })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {} })))
    forgetSessionSnapshot()
  })
  afterEach(() => {
    act(() => { forgetSessionSnapshot() })
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/hq')
  })
  const restoredDialog = () => document.querySelector('[role="dialog"]')
  const restoreControl = () => (queryByRole(document.body, 'button', { name: '戻す' }) ?? queryByRole(document.body, 'menuitem', { name: '戻す' })) as HTMLButtonElement | null
  const noWrites = () => {
    expect(restoreApi).not.toHaveBeenCalled()
    expect(checkConnection.mock.calls.some(([, options]) => options?.method && options.method !== 'GET')).toBe(false)
    expect(vi.mocked(fetch).mock.calls.some(([, options]) => options?.method && options.method !== 'GET')).toBe(false)
  }
  async function openArchived(layout: 'card' | 'table') {
    await render()
    await chooseFavoriteFilter(/^アーカイブ/)
    await act(async () => { container.querySelector<HTMLButtonElement>(layout === 'card' ? 'button[aria-label="カード"]' : 'button[aria-label="表"]')!.click() })
    if (layout === 'table') {
      await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="架空の保管店の操作"]')!.click() })
    }
  }
  for (const layout of ['card', 'table'] as const) {
    it(`${layout}の管理者にはオーナー限定の理由を示し、窓も変更要求も増やさない`, async () => {
      role.value = 'admin'
      await openArchived(layout)
      const restore = restoreControl()!
      expect(restore).toBeTruthy()
      expect(restore.getAttribute('aria-disabled')).toBe('true')
      expect(restore.hasAttribute('data-permission-locked')).toBe(true)
      const ids = (restore.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
      expect(ids.map(id => document.getElementById(id)?.textContent)).toEqual([PERMISSION_LOCK_REASON.owner])
      await act(async () => { restore.focus() })
      const tips = [...document.querySelectorAll('[role="tooltip"]')]
      expect(tips).toHaveLength(1)
      expect(tips[0].textContent).toBe(PERMISSION_LOCK_REASON.owner)
      await act(async () => { restore.click() })
      expect(restoredDialog()).toBeNull()
      await act(async () => { restoreCallbacks[layout].at(-1)!() })
      expect(restoredDialog()).toBeNull()
      noWrites()
    })
    it(`${layout}のオーナーは従来の本人確認の窓を開ける`, async () => {
      await openArchived(layout)
      const restore = restoreControl()!
      expect(restore).toBeTruthy()
      expect(restore.getAttribute('aria-disabled')).toBeNull()
      await act(async () => { restore.click() })
      expect(restoredDialog()?.textContent).toContain('「架空の保管店」をアーカイブから戻しますか？')
      expect(restoredDialog()?.textContent).toContain('本人確認して戻す')
      expect(restoredDialog()?.textContent).toContain('戻した直後は「止まっている」状態です。')
      noWrites()
    })
    it.each(['viewer', 'staff', null, 'read-proxy'] as const)(`${layout}の%sには復元入口を新設しない`, async staffRole => {
      role.value = staffRole === 'read-proxy' ? 'owner' : staffRole
      if (staffRole === 'read-proxy') rememberSessionSnapshot({ impersonation: { id: 'archive-read', tenantId: 'fixture-tenant', mode: 'read', piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' })
      await openArchived(layout)
      expect(restoreControl()).toBeNull()
      expect(restoreCallbacks[layout]).toHaveLength(0)
      expect(restoredDialog()).toBeNull()
      noWrites()
    })
    it.each(['admin', 'read-proxy'] as const)(`${layout}の古いオーナー操作は%sへ変わると窓を開かない`, async nextRole => {
      await openArchived(layout)
      const oldControl = restoreControl()!
      const oldCallback = restoreCallbacks[layout].at(-1)!
      expect(oldControl).toBeTruthy()
      expect(oldCallback).toBeTypeOf('function')
      await act(async () => {
        if (nextRole === 'admin') role.value = verifiedStaffRole('admin')
        else rememberSessionSnapshot({ impersonation: { id: 'archive-read', tenantId: 'fixture-tenant', mode: 'read', piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' })
        root.render(<HqHomeV8 />)
      })
      await act(async () => { oldControl.click(); oldCallback() })
      expect(restoredDialog()).toBeNull()
      expect(Boolean(restoreControl())).toBe(nextRole === 'admin')
      noWrites()
    })
  }
})

it('表の対応件数は対応が要る全種類を数える', async () => {
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).toContain('6 件')
})

it('接続の件数が取得できないとき不明とし、再読込できる', async () => {
  attention.mockRejectedValue(new Error('offline'))
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).not.toContain('0 件')
  expect(container.textContent).toContain('対応件数：表示できませんでした')
  attention.mockResolvedValue({ success: true, data: { items: [{ accountId: 'acc-1', counts: { connections: 2, unhandledChats: 0, pendingBookings: 0, unpaid: 0, stoppedDeliveries: 0 } }] } })
  await act(async () => { [...container.querySelectorAll('button')].find(button => button.textContent === 'もう一度読み込む')!.click() })
  expect(container.querySelector('tbody tr')!.children[3].textContent).toContain('1 件')
})

it('接続の問題の帯は接続のみ、表は全種類の合計を出す', async () => {
  await render()
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="表"]')!.click() })
  const band = [...container.querySelectorAll('[data-kpi-presentation]')].find(el => el.textContent?.includes('接続に問題'))
  expect(band?.textContent).toMatch(/1\s*件/)
  expect(band?.textContent).toContain('要確認 1')
  expect(band?.textContent).not.toContain('未確認 0')
  expect(container.querySelector('tbody tr')!.children[3].textContent).toContain('6 件')
  expect(container.querySelector('thead')!.textContent).toContain('対応が要る')
})

it('対応件数が取得できなくてもアカウントから接続状態を数える', async () => {
  attention.mockRejectedValue(new Error('offline'))
  await render()
  const band = [...container.querySelectorAll('[data-kpi-presentation]')].find(el => el.textContent?.includes('接続に問題'))
  expect(band?.textContent).toContain('要確認 1')
  expect(band?.textContent).not.toContain('未確認 0')
  expect(band?.textContent).toMatch(/1\s*件/)
})

it('要確認5・未確認1のとき接続に問題6アカウントと内訳を示す', async () => {
  accounts.mockResolvedValue({ success: true, data: [
    ...Array.from({ length: 5 }, (_, i) => ({ ...warnedAccount, id: `warn-${i}`, name: `要確認${i}` })),
    { ...warnedAccount, id: 'unknown', name: '未確認', connection: { status: 'unknown' } },
  ] })
  await render()
  const band = [...container.querySelectorAll('[data-kpi-presentation]')].find(el => el.textContent?.includes('接続に問題'))
  expect(band?.textContent).toContain('要確認 5・未確認 1')
  expect(band?.textContent).toMatch(/6\s*件/)
  expect(band?.querySelector('button[aria-label="接続に問題：要確認 5・未確認 1を開く"]')).toBeTruthy()
})

describe('統括のアカウントフォルダの並び替え', () => {
  const two = (first: string, second: string) => ({ success: true, data: { folders: [
    { id: first, name: first === 'folder-a' ? '関東' : '関西', displayOrder: 0, color: null, itemCount: 0 },
    { id: second, name: second === 'folder-a' ? '関東' : '関西', displayOrder: 1, color: null, itemCount: 0 },
  ], total: 0, unclassifiedCount: 0 } })
  const names = () => [...container.querySelectorAll<HTMLElement>('[aria-label^="フォルダ「"][aria-label$="」の操作"]')]
    .map(button => button.getAttribute('aria-label')!.replace(/^フォルダ「|」の操作$/g, '')).filter((name, index, all) => all.indexOf(name) === index && name !== 'すべて' && name !== '未分類')
  async function pressDown() {
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="フォルダ「関東」の操作"]')!.click() })
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.trim() === '並べ替える（下へ）')!.click() })
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
  }
  beforeEach(() => { folderOrder.swap.mockReset(); folderOrder.update.mockReset(); folderOrder.toast.mockReset() })

  it('下へは隣と1回の要求で入れ替え、片方ずつの更新は送らない', async () => {
    accountFolders.mockResolvedValue(two('folder-a', 'folder-b'))
    folderOrder.swap.mockResolvedValue({ success: true, data: { swapped: ['folder-a', 'folder-b'] } })
    await render()
    accountFolders.mockResolvedValue(two('folder-b', 'folder-a'))
    await pressDown()
    expect(folderOrder.swap).toHaveBeenCalledExactlyOnceWith('folder-a', 'folder-b')
    expect(folderOrder.update).not.toHaveBeenCalled()
    expect(names()).toEqual(['関西', '関東'])
  })

  it('ほかの人と食い違えば最新の並びを見せ、読み直してから並べ替える案内を出す', async () => {
    const { ApiError } = await import('@/lib/api')
    accountFolders.mockResolvedValue(two('folder-a', 'folder-b'))
    folderOrder.swap.mockRejectedValue(new ApiError(409, 'フォルダが更新されました', 'VERSION_CONFLICT'))
    await render()
    await pressDown()
    expect(names()).toEqual(['関東', '関西'])
    expect(folderOrder.toast).toHaveBeenCalledWith('ほかの人が先にフォルダを変更しました。読み直してから並べ替えてください。', expect.objectContaining({ tone: 'error' }))
  })
})
