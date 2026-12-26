// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  account: 'a',
  role: 'owner' as string,
  contextId: null as string | null,
  list: vi.fn(),
  context: vi.fn(),
  select: vi.fn(),
  media: vi.fn(),
  save: vi.fn(),
  link: vi.fn(),
  fetchApi: vi.fn(),
  notice: vi.fn(),
  saveNotice: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/settings/booking-media',
}))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: net.account }) }))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
  useHideSettingsNav: () => {},
  useSettingsNavInline: () => {},
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => net.role,
  canManageRole: (role: string) => role === 'owner' || role === 'admin',
}))
vi.mock('@/components/shared/use-permission-lock-reason', () => ({
  usePermissionLockReason: (allowed: boolean, need?: string) => (
    allowed ? undefined : net.role === 'viewer' ? '閲覧のみのため変更できません' : need === 'manager' ? 'この操作はオーナーか管理者だけができます。' : 'この機能を変える権限がありません'
  ),
}))
vi.mock('@/lib/api', async (load) => ({ ...await load<typeof import('@/lib/api')>(), fetchApi: net.fetchApi }))
vi.mock('@/lib/restaurant-test-api', () => ({
  restaurantTestApi: {
    listStores: net.list,
    storeContext: net.context,
    selectStore: net.select,
    mediaLinks: net.media,
    saveMediaLink: net.save,
    reservationLink: net.link,
    closeNotificationSettings: net.notice,
    saveCloseNotificationSettings: net.saveNotice,
    snapshot: async () => ({ data: { memberships: [] } }),
  },
}))
vi.mock('@/lib/admin-version-cache', () => ({
  loadAdminVersionDetail: async () => ({ version: '2.7.0', deploy_env: 'staging' }),
}))
vi.mock('@/lib/line-accounts-cache', () => ({
  loadLineAccounts: async () => ({
    success: true,
    data: [
      { id: 'a', name: '対象LINE-A' },
      { id: 'b', name: '対象LINE-B' },
    ],
  }),
}))

import BookingMedia from './screen'
import { ApiError } from '@/lib/api'

type ChannelFixture = {
  code: string
  status: string
  daysWithoutReceipt: number | null
  receiveMethod: string
  emailImportSupported: boolean
  emailImportEnabled: boolean
  emailImportVersion: number
  heldCount: number
  expiringHeldCount: number
  nearestHeldExpiresAt: string | null
  daysUntilNearestHeldExpiry: number | null
  overdueCount?: number
  upcomingExpiringCount?: number
  daysUntilNearestUpcomingHeldExpiry?: number | null
}

let channelFixtures: ChannelFixture[] = []

function baseMediaRows() {
  return [
    {
      code: 'hotpepper',
      name: 'ホットペッパー',
      acceptsReservations: 1 as const,
      emailImportSupported: 1 as const,
      pageUrl: 'https://hotpepper.jp/strJ001/',
      loginUrl: 'https://manager.hotpepper.jp/',
      closeOnBooking: 1 as const,
      version: 3,
    },
    {
      code: 'tabelog',
      name: '食べログ',
      acceptsReservations: 1 as const,
      emailImportSupported: 1 as const,
      pageUrl: 'https://tabelog.com/shop/',
      loginUrl: 'https://owner.tabelog.com/',
      closeOnBooking: 1 as const,
      version: 2,
    },
    {
      code: 'retty',
      name: 'Retty',
      acceptsReservations: 0 as const,
      emailImportSupported: 0 as const,
      pageUrl: 'https://retty.me/shop/',
      loginUrl: null,
      closeOnBooking: 0 as const,
      version: 1,
    },
    {
      code: 'google',
      name: 'Google',
      acceptsReservations: 1 as const,
      emailImportSupported: 0 as const,
      pageUrl: 'https://g.page/shop',
      loginUrl: 'https://business.google.com/',
      closeOnBooking: 0 as const,
      version: 1,
    },
    {
      code: 'ikyu',
      name: '一休',
      acceptsReservations: 1 as const,
      emailImportSupported: 0 as const,
      pageUrl: 'https://restaurant.ikyu.com/shop/',
      loginUrl: null,
      closeOnBooking: 0 as const,
      version: 1,
    },
  ]
}

function defaultChannels(): ChannelFixture[] {
  return [
    {
      code: 'hotpepper',
      status: 'receiving',
      daysWithoutReceipt: 0,
      receiveMethod: 'email_forward',
      emailImportSupported: true,
      emailImportEnabled: true,
      emailImportVersion: 1,
      heldCount: 0,
      expiringHeldCount: 0,
      nearestHeldExpiresAt: null,
      daysUntilNearestHeldExpiry: null,
    },
    {
      code: 'tabelog',
      status: 'not_receiving',
      daysWithoutReceipt: 7,
      receiveMethod: 'email_forward',
      emailImportSupported: true,
      emailImportEnabled: true,
      emailImportVersion: 0,
      heldCount: 0,
      expiringHeldCount: 0,
      nearestHeldExpiresAt: null,
      daysUntilNearestHeldExpiry: null,
    },
  ]
}

beforeEach(() => {
  vi.resetAllMocks()
  net.account = 'a'
  net.role = 'owner'
  net.contextId = null
  channelFixtures = defaultChannels()

  net.list.mockResolvedValue({
    data: {
      stores: [{ id: 'current', name: '現在の店', line_account_id: 'a', status: 'active' }],
    },
  })
  net.context.mockImplementation(async () => ({
    data: { selectedStore: net.contextId ? { id: net.contextId, name: '現在の店' } : null },
  }))
  net.select.mockImplementation(async (_account, id) => {
    net.contextId = id
    return { data: { selectedStore: { id, name: '店' } } }
  })
  net.media.mockResolvedValue({ data: baseMediaRows() })
  net.link.mockResolvedValue({ data: { url: 'https://fixture.invalid/reserve', html: '', available: true } })
  net.save.mockResolvedValue({ data: { version: 4 } })
  net.notice.mockResolvedValue({
    data: { notifyReopen: false, recipientMode: 'responsible', membershipIds: [], version: 1 },
  })
  net.saveNotice.mockResolvedValue({ data: { version: 2 } })
  net.fetchApi.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
    if (url.startsWith('/api/restaurant-test/channels')) {
      return { success: true, data: channelFixtures.map((c) => ({ ...c })) }
    }
    if (url.startsWith('/api/restaurant-test/media-email-import/') && init?.method === 'PUT') {
      const code = decodeURIComponent(url.split('/media-email-import/')[1]!.split('?')[0]!)
      const body = JSON.parse(init.body ?? '{}') as {
        storeId: string
        enabled: boolean
        expectedVersion: number
        heldAction?: 'import' | 'archive'
      }
      const target = channelFixtures.find((c) => c.code === code)!
      target.emailImportEnabled = body.enabled
      target.emailImportVersion = body.expectedVersion + 1
      if (!body.enabled) {
        target.heldCount = 2
        target.expiringHeldCount = 1
        target.daysUntilNearestHeldExpiry = 5
      } else {
        const count = target.heldCount
        target.heldCount = 0
        target.expiringHeldCount = 0
        target.daysUntilNearestHeldExpiry = null
        return {
          success: true,
          data: {
            ...target,
            storeId: body.storeId,
            importedCount: body.heldAction === 'import' ? count : 0,
            archivedCount: body.heldAction === 'archive' ? count : 0,
            failedHeldCount: 0,
          },
        }
      }
      return {
        success: true,
        data: { ...target, storeId: body.storeId, importedCount: 0, archivedCount: 0, failedHeldCount: 0 },
      }
    }
    throw new Error(`Unexpected fetchApi call: ${url}`)
  })
})

afterEach(cleanup)

function rowFor(name: string): HTMLElement {
  return screen.getByText(name, { exact: true }).closest('tr')!
}
/** 行の「…」を開いて、選んだ操作を押す。 */
async function rowAction(name: string, action: string) {
  fireEvent.click(within(rowFor(name)).getByRole('button', { name: `${name}のその他操作` }))
  fireEvent.click(await screen.findByRole('menuitem', { name: action, exact: true }))
}
const stateOf = (name: string) => rowFor(name).querySelectorAll('td')[1]!.textContent
const importCalls = () => net.fetchApi.mock.calls.filter(([url, init]) => String(url).includes('/media-email-import/') && init?.method === 'PUT').map(([url, init]) => ({ url: String(url), body: JSON.parse(init.body) }))

it('つなげる予約サイトだけを決まった順に出し、状態は「予約経路の連携」と同じ言葉。ほかの媒体はリンクだけを下に出す', async () => {
  render(<BookingMedia />)
  await screen.findByText('ホットペッパー')
  expect([...document.querySelectorAll('[data-design="booking-media"] tbody tr')].map((tr) => tr.querySelector('td')!.textContent)).toEqual([expect.stringContaining('ホットペッパー'), expect.stringContaining('食べログ')])
  expect(stateOf('ホットペッパー')).toBe('接続済み')
  expect(stateOf('食べログ')).toBe('7日届いていない')
  const others = within(screen.getByRole('region', { name: 'ほかの媒体のリンク' }))
  for (const name of ['Retty', 'Google', '一休']) expect(others.getByText(name)).toBeTruthy()
  expect(others.queryByText('接続解除')).toBeNull()
})

it('つないでいる媒体に残った保留は、「…」から件数付きで取り込める', async () => {
  channelFixtures[0]!.heldCount = 2
  render(<BookingMedia />)
  await screen.findByText('ホットペッパー')
  await rowAction('ホットペッパー', '保留の 2 通を取り込む')
  const dialog = await screen.findByRole('dialog', { name: 'ホットペッパーの保留メールを再試行' })
  fireEvent.click(within(dialog).getByRole('button', { name: '取り込む' }))
  await waitFor(() => expect(importCalls().at(-1)?.body).toMatchObject({ enabled: true, heldAction: 'import' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  fireEvent.click(within(rowFor('ホットペッパー')).getByRole('button', { name: 'ホットペッパーのその他操作' }))
  await screen.findByRole('menuitem', { name: '接続解除' })
  expect(screen.queryByRole('menuitem', { name: /保留の/ })).toBeNull()
})

it('つないでいても、保管中の原文の期限は警告し、つなぎ直す操作は求めない', async () => {
  Object.assign(channelFixtures[0]!, { emailImportEnabled: true, heldCount: 0, expiringHeldCount: 1, daysUntilNearestHeldExpiry: 5 })
  render(<BookingMedia />)
  const warning = await screen.findByText(/解除中に受け取った予約メール 1 通が、あと 5 日で保管期限/)
  expect(warning.textContent).not.toContain('［もう一度つなぐ］')
})

it('期限を過ぎて削除待ちの原文は、あと0日ではなく超過を知らせる', async () => {
  Object.assign(channelFixtures[0]!, { emailImportEnabled: false, heldCount: 0, expiringHeldCount: 1, daysUntilNearestHeldExpiry: 0 })
  render(<BookingMedia />)
  const warning = await screen.findByText(/保管期限を過ぎました/)
  expect(warning.textContent).toContain('自動で削除します')
  expect(warning.textContent).not.toContain('あと 0 日')
  expect(screen.queryByRole('button', { name: 'つなぎ直す・保管を選ぶ' })).toBeNull()
})

it('期限超過と7日以内のメールが混在しても、それぞれを警告し期限前の保留を選べる', async () => {
  Object.assign(channelFixtures[0]!, { emailImportEnabled: false, heldCount: 1, expiringHeldCount: 2,
    daysUntilNearestHeldExpiry: 0, overdueCount: 1, upcomingExpiringCount: 1, daysUntilNearestUpcomingHeldExpiry: 4 })
  render(<BookingMedia />)
  expect(await screen.findByText(/保管期限を過ぎました/)).toBeTruthy()
  expect(screen.getByText(/あと 4 日で保管期限（最長30日）を迎えます/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'つなぎ直す・保管を選ぶ' }))
  const dialog = await screen.findByRole('dialog', { name: 'ホットペッパーをもう一度つなぐ' })
  expect(within(dialog).getByText(/保管期限を過ぎました/)).toBeTruthy()
  expect(within(dialog).getByText(/あと 4 日で保管期限/)).toBeTruthy()
})

it('接続解除は確認してから送り、他行の未保存のリンクと期限の警告を残す。つなぎ直す窓で取り込みまたは保管だけを選べる', async () => {
  render(<BookingMedia />)
  await screen.findByText('ホットペッパー')

  await rowAction('食べログ', 'リンクを変更する')
  const editDialog = await screen.findByRole('dialog', { name: '食べログの URL', exact: true })
  fireEvent.change(within(editDialog).getByRole('textbox', { name: '店舗ページの URL' }), { target: { value: 'https://tabelog.com/unsaved-edit/' } })
  fireEvent.click(within(editDialog).getByRole('button', { name: '変更する', exact: true }))

  await rowAction('ホットペッパー', '接続解除')
  const stopDialog = await screen.findByRole('dialog', { name: 'ホットペッパーの接続を解除しますか？' })
  expect(stopDialog.textContent).toContain('解除中に届いた予約メールは最長30日保管します')
  fireEvent.click(within(stopDialog).getByRole('button', { name: 'キャンセル' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(importCalls()).toHaveLength(0)
  await rowAction('ホットペッパー', '接続解除')
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'ホットペッパーの接続を解除しますか？' })).getByRole('button', { name: '接続解除' }))
  await waitFor(() => expect(importCalls()).toEqual([{ url: expect.stringContaining('/media-email-import/hotpepper'), body: expect.objectContaining({ enabled: false, expectedVersion: 1 }) }]))

  await waitFor(() => expect(stateOf('ホットペッパー')).toBe('接続解除中（保留 2 通）'))
  expect(screen.getByText(/あと 5 日で保管期限（最長30日）を迎えます/)).toBeTruthy()

  await rowAction('ホットペッパー', 'もう一度つなぐ')
  const resumeDialog = await screen.findByRole('dialog', { name: 'ホットペッパーをもう一度つなぐ', exact: true })
  await within(resumeDialog).findByText('対象LINE-A')
  expect(within(resumeDialog).getByText('現在の店')).toBeTruthy()
  expect(within(resumeDialog).getByText(/解除中に受け取ったメールのうち 1 通が、あと 5 日で保管期限（最長30日）を迎えます/)).toBeTruthy()
  fireEvent.click(within(resumeDialog).getByRole('radio', { name: /取り込まない（保管だけにする/ }))
  fireEvent.click(within(resumeDialog).getByRole('button', { name: 'つなぐ', exact: true }))
  await waitFor(() => expect(importCalls().at(-1)?.body).toMatchObject({ enabled: true, expectedVersion: 2, heldAction: 'archive' }))
  await waitFor(() => expect(stateOf('ホットペッパー')).toBe('接続済み'))

  fireEvent.click(await screen.findByRole('button', { name: '保存する' }))
  await waitFor(() => expect(net.save).toHaveBeenCalledWith('a', 'tabelog', expect.objectContaining({ pageUrl: 'https://tabelog.com/unsaved-edit/' })))
})

it('前に一部だけ外していた店には「だけ知らせます」と出し、［全部の媒体にする］で画面に出ている予約サイトだけをそろえる', async () => {
  const media = baseMediaRows().map((row) => row.code === 'tabelog' ? { ...row, closeOnBooking: 0 as const } : row.code === 'ikyu' ? { ...row, pageUrl: null } : row)
  net.media.mockResolvedValue({ data: media })
  render(<BookingMedia />)
  expect(await screen.findByText(/いまはホットペッパーだけ知らせます/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '全部の媒体にする' }))
  expect(screen.queryByText(/だけ知らせます/)).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: '保存する' }))
  await waitFor(() => expect(net.save).toHaveBeenCalledTimes(2))
  expect(net.save.mock.calls.map((call) => call[1]).sort()).toEqual(['google', 'tabelog'])
})

it.each([
  ['viewer', '閲覧のみのため変更できません'],
  ['staff', 'この操作はオーナーか管理者だけができます。'],
])('%s には行の「…」を灰色と理由で出し、押しても窓を開かず何も送らない', async (role, reason) => {
  net.role = role
  Object.assign(channelFixtures[0]!, { emailImportEnabled: false, heldCount: 3 })
  render(<BookingMedia />)
  await screen.findByText('ホットペッパー')
  for (const name of ['ホットペッパー', '食べログ', 'Retty']) {
    const more = screen.getByRole('button', { name: `${name}のその他操作` })
    expect(more.getAttribute('aria-disabled')).toBe('true')
    const describedBy = more.getAttribute('aria-describedby')
    expect(describedBy ? document.getElementById(describedBy)?.textContent : null).toBe(reason)
    fireEvent.click(more)
    fireEvent.keyDown(more, { key: 'Enter' })
  }
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(importCalls()).toHaveLength(0)
})

it('つなぎ直しの通信失敗では窓と選択を残して再試行でき、409競合では再読込の帯を出す', async () => {
  channelFixtures[0]!.emailImportEnabled = false
  channelFixtures[0]!.emailImportVersion = 2
  channelFixtures[0]!.heldCount = 1

  let failMode: '500' | '409' | null = '500'
  const baseFetch = net.fetchApi.getMockImplementation()!
  net.fetchApi.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
    if (url.startsWith('/api/restaurant-test/media-email-import/') && init?.method === 'PUT') {
      if (failMode === '500') throw new ApiError(500, '一時的な障害')
      if (failMode === '409') throw new ApiError(409, '競合', 'version_conflict')
    }
    return baseFetch(url, init)
  })

  render(<BookingMedia />)
  await screen.findByText('ホットペッパー')

  await rowAction('ホットペッパー', 'もう一度つなぐ')
  const dialog = await screen.findByRole('dialog', {
    name: 'ホットペッパーをもう一度つなぐ',
    exact: true,
  })
  const archiveRadio = within(dialog).getByRole('radio', { name: /取り込まない（保管だけにする/ }) as HTMLInputElement
  fireEvent.click(archiveRadio)
  fireEvent.click(within(dialog).getByRole('button', { name: 'つなぐ', exact: true }))

  await within(dialog).findByRole('alert')
  expect(archiveRadio.checked).toBe(true)

  failMode = '409'
  fireEvent.click(within(dialog).getByRole('button', { name: 'つなぐ', exact: true }))
  await screen.findByText(/ほかの人が先にこの店の媒体の設定を変えました/)
  expect(screen.queryByRole('dialog', { name: 'ホットペッパーをもう一度つなぐ' })).toBeNull()

  failMode = null
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む', exact: true }))
  await waitFor(() => expect(screen.queryByText(/ほかの人が先にこの店の媒体の設定を変えました/)).toBeNull())
})
