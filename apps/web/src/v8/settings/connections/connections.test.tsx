// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  style: 'restaurant', role: 'owner', query: '', push: vi.fn(), replace: vi.fn(),
  google: vi.fn(), shopInstall: vi.fn(), pick: vi.fn(), selected: { id: 'acc-1' as string | null }, accounts: [{ id: 'acc-1', name: '見本 アカウント' }, { id: 'acc-2', name: '2号店' }], instagram: vi.fn(), mail: vi.fn(), sheets: vi.fn(), stripe: vi.fn(), connector: vi.fn(), booking: vi.fn(), visible: vi.fn(), get: vi.fn(), shopify: vi.fn(),
  sites: { sites: null as unknown, failed: false, refresh: vi.fn() },
  store: { status: 'ready', id: 'st-1', stores: [{ id: 'st-1', name: '見本 渋谷店' }, { id: 'st-2', name: '見本 恵比寿店' }], choose: vi.fn() },
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: h.push, replace: h.replace }), usePathname: () => '/settings/connections', useSearchParams: () => new URLSearchParams(h.query) }))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/components/shell/page-chrome', async (original) => ({ ...await original<object>(), usePageTitle: () => undefined, usePageCrumbs: () => undefined }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: h.selected.id, setSelectedAccountId: h.pick, accounts: h.accounts }) }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ status: 'ready', data: { style: h.style, styleSelected: true } }) }))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<object>(), useStaffRole: () => h.role }))
vi.mock('@/lib/feature-visibility-cache', () => ({ loadFeatureVisibility: h.visible }))
vi.mock('@/lib/restaurant-google-api', () => ({ restaurantGoogleApi: { connection: h.google } }))
vi.mock('@/lib/api/helpers/booking-payment-admin', async (original) => ({ ...await original<object>(), bookingPaymentAdminApi: { connection: h.stripe } }))
vi.mock('@/v8/booking-menus/public/lib-booking-channels/index', () => ({ bookingChannelsApi: { channels: h.booking } }))
vi.mock('@/lib/api/helpers/shopping', () => ({ shoppingApi: { connection: h.shopify, install: h.shopInstall } }))
vi.mock('@/lib/api', async (original) => ({ ...await original<object>(), fetchApi: h.get, api: {
  instagram: { connection: h.instagram }, accountEmail: { connection: h.mail }, webhooks: { googleSheets: { connection: h.sheets } }, ecCommerce: { connector: h.connector },
} }))
vi.mock('../booking-media/use-store-selection', () => ({ useBookingMediaStoreSelection: () => h.store }))
vi.mock('./use-booking-sites', () => ({ useBookingSites: () => h.sites }))
vi.mock('./booking-site-connect', () => ({ default: ({ site }: { site: { code: string } }) => <p>窓：{site.code}</p> }))
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import ConnectionsScreen from './screen'

const site = (code: string, extra = {}) => ({ code, connected: false, paused: false, started: false, verification: null, storeCode: null, lastReceivedAt: null, loginUrl: null, ...extra })
const shop = (extra = {}) => ({ ready: false, connected: false, shopName: null, adminUrl: null, unreadable: false, billingApproved: false, billingUrl: null, legalNotice: false, published: false, collectionId: null, collections: [], ...extra })
const ok = (data: unknown) => Promise.resolve({ success: true, data })
beforeEach(() => {
  Object.assign(h, { style: 'restaurant', role: 'owner', query: '' })
  verifiedStaffRole('owner')
  h.store.id = 'st-1'
  h.sites = { sites: [site('tabelog', { connected: true }), site('hotpepper'), site('gurunavi', { started: true }), site('retty', { paused: true }), site('ikyu')], failed: false, refresh: vi.fn() }
  h.visible.mockImplementation(() => ok({ features: {} }))
  h.google.mockResolvedValue({ connection: { status: 'connected' } })
  h.instagram.mockImplementation(() => ok({ state: 'disconnected' }))
  h.mail.mockImplementation(() => ok({ status: 'pending' }))
  h.sheets.mockImplementation(() => ok({ oauthConfigured: true, connection: { status: 'expired' } }))
  h.stripe.mockImplementation(() => ok({ ready: true, connected: false, testMode: true, accountIdTail: null, connectedAt: null, dashboardUrl: null }))
  h.get.mockImplementation(() => ok([{ name: 'Claude', status: 'active', ready: true }, { name: 'ChatGPT', status: 'stopped', ready: true }]))
  h.connector.mockImplementation(() => ok({ connector: null }))
  h.shopify.mockImplementation(() => ok(shop()))
  h.booking.mockImplementation(() => ok({ channels: [{ key: 'epark', status: 'preparing' }], staff: [{ status: 'connected' }] }))
})
afterEach(() => { h.selected.id = 'acc-1'; cleanup(); vi.clearAllMocks() })

const button = (name: string) => screen.findByRole('button', { name })
const row = async (name: string) => (await screen.findByText(name)).closest('li') as HTMLElement
const names = () => screen.getAllByRole('listitem').map((item) => item.querySelector('span span')?.textContent)

it('どの行も、本物のつなぎ具合を出す', async () => {
  render(<ConnectionsScreen />)
  await button('Stripe：連携')
  expect(within(await row('食べログ')).getByText('連携中')).toBeTruthy()
  await button('ホットペッパーグルメ：連携')
  await button('楽天ぐるなび：つづける')
  await button('Retty：つなぎ直す')
  expect(within(await row('Google ビジネス')).getByRole('link').getAttribute('href')).toBe('/settings/sns?service=google')
  expect((await screen.findByRole('link', { name: 'Instagram：連携' })).getAttribute('href')).toBe('/settings/sns?service=instagram')
  await button('メール：つづける')
  expect(screen.getByRole('link', { name: 'Google スプレッドシート：つなぎ直す' })).toBeTruthy()
  expect(within(await row('Claude')).getByText('連携中')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'ChatGPT：連携' }).getAttribute('href')).toBe('/settings/ai-connect?app=chatgpt')
})

it('一休は予約サイトの一番下。使わないサービスは並べない', async () => {
  render(<ConnectionsScreen />)
  await button('Stripe：連携')
  const list = names()
  expect(list.slice(0, 5)).toEqual(['食べログ', 'ホットペッパーグルメ', '楽天ぐるなび', 'Retty', '一休.com レストラン'])
  for (const name of ['ほかの AI', 'EC-CUBE', 'Shopify', 'ほかのサービス', 'Google 広告']) expect(list).not.toContain(name)
})

it('1つが読めなくても、ほかの行は出し、押すと読み直す', async () => {
  h.google.mockRejectedValueOnce(new Error('down'))
  render(<ConnectionsScreen />)
  const retry = await button('Google ビジネス：もう一度読み込む')
  await button('Stripe：連携')
  fireEvent.click(retry)
  await waitFor(async () => expect(within(await row('Google ビジネス')).getByText('連携中')).toBeTruthy())
})

it('つなぐ設定がそろっていない Stripe は出さない。つないだ後なら出す', async () => {
  h.stripe.mockImplementation(() => ok({ ready: false, connected: false, testMode: true }))
  const view = render(<ConnectionsScreen />)
  await screen.findByRole('link', { name: 'Instagram：連携' })
  await waitFor(() => expect(h.stripe).toHaveBeenCalled())
  expect(screen.queryByText('お支払い')).toBeNull()
  view.unmount()
  h.stripe.mockImplementation(() => ok({ ready: false, connected: true, testMode: true }))
  render(<ConnectionsScreen />)
  expect(within(await row('Stripe')).getByText('連携中')).toBeTruthy()
})

it('スタッフは一覧を見られるが、つなぐ操作はできない', async () => {
  h.role = verifiedStaffRole('staff')
  render(<ConnectionsScreen />)
  const connect = await button('ホットペッパーグルメ：連携')
  expect(connect.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(connect)
  expect(screen.queryByText('窓：hotpepper')).toBeNull()
  expect(h.get).not.toHaveBeenCalled()
})

it('グルメサイトは窓を開き、解除中の物は扱いを決める画面へ進む', async () => {
  render(<ConnectionsScreen />)
  fireEvent.click(await button('ホットペッパーグルメ：連携'))
  expect(screen.getByText('窓：hotpepper')).toBeTruthy()
  fireEvent.click(await button('Retty：つなぎ直す'))
  expect(h.push).toHaveBeenCalledWith('/settings/booking-media')
})

it('お店が決まらない時は、先に選ぶ', async () => {
  h.store.id = ''
  h.sites = { sites: null, failed: false, refresh: vi.fn() }
  render(<ConnectionsScreen />)
  fireEvent.click(await button('食べログ：連携'))
  expect(screen.getByRole('dialog', { name: 'どのお店をつなぎますか？' })).toBeTruthy()
})

it('Stripe から断って戻った時は、理由を出し、閉じると付いた印を消す', async () => {
  h.query = 'stripe=denied'
  render(<ConnectionsScreen />)
  const dialog = await screen.findByRole('dialog', { name: 'Stripe をつなぐ' })
  expect(within(dialog).getByText(/Stripe で許可されませんでした/)).toBeTruthy()
  fireEvent.click(within(dialog).getAllByRole('button', { name: '閉じる' })[0]!)
  expect(h.replace).toHaveBeenCalledWith('/settings/connections', { scroll: false })
})

it('サロンだけ、ホットペッパービューティーを準備中で出す。押せない', async () => {
  h.style = 'salon'
  render(<ConnectionsScreen />)
  const beauty = await row('ホットペッパービューティー')
  expect(within(beauty).getByText('準備中')).toBeTruthy()
  expect(within(beauty).queryByRole('button')).toBeNull()
  expect(within(beauty).queryByRole('link')).toBeNull()
})

it('予約機能を使わないサロンには、ホットペッパービューティーを出さない', async () => {
  h.style = 'salon'
  h.visible.mockImplementation(() => ok({ features: { booking: false } }))
  render(<ConnectionsScreen />)
  await button('Instagram：連携').catch(() => screen.findByRole('link', { name: 'Instagram：連携' }))
  expect(names()).not.toContain('ホットペッパービューティー')
})

it('サロン以外の予約の店は、使えるカレンダーだけを出す。予約サイトは出さない', async () => {
  h.style = 'lesson'
  render(<ConnectionsScreen />)
  expect(within(await row('Google カレンダー')).getByText('連携中')).toBeTruthy()
  expect(names()).not.toContain('EPARK')
  expect(names()).not.toContain('ホットペッパービューティー')
  expect(names()).not.toContain('食べログ')
})

it('ネットショップは、つないでいる物だけを「EC連携」の入口として出す', async () => {
  h.style = 'ec'
  h.connector.mockImplementation(() => ok({ connector: { provider: 'ec_cube', status: 'connected' } }))
  render(<ConnectionsScreen />)
  expect(within(await row('EC-CUBE')).getByRole('link').getAttribute('href')).toBe('/ec-commerce')
})

it('Shopify を読めない時も、つなぎ直しと解除へ進める', async () => {
  h.shopify.mockImplementation(() => ok(shop({ ready: true, connected: true, unreadable: true, shopName: '見本の店' })))
  render(<ConnectionsScreen />)
  fireEvent.click(await button('Shopify：つなぎ直す'))
  expect(await screen.findByText(/見本の店 の情報を読めませんでした/)).toBeTruthy()
  expect(await button('Shopify を開く')).toBeTruthy()
  fireEvent.click(await button('連携を解除する'))
  expect(await button('連携を解除する')).toBeTruthy()
})

const LINK = `mihon.myshopify.com~1798700000~${'a'.repeat(64)}`
it('Shopify の中の musubo の画面から来た時は、つなぐお店とアカウントを見せてから、そのお店につなぐ', async () => {
  h.query = `shopify_link=${LINK}`
  h.shopify.mockImplementation(() => ok(shop({ ready: true })))
  h.shopInstall.mockRejectedValue(new Error('stop'))
  render(<ConnectionsScreen />)
  expect(await screen.findByText('mihon.myshopify.com')).toBeTruthy()
  expect(screen.getByText('見本 アカウント')).toBeTruthy()
  fireEvent.click(await button('連携する'))
  await waitFor(() => expect(h.shopInstall).toHaveBeenCalledWith('acc-1', LINK))
})

it('もう別のお店とつながっているアカウントでは、新しいお店がつながったと見せない', async () => {
  h.query = `shopify_link=${LINK}`
  h.shopify.mockImplementation(() => ok(shop({ ready: true, connected: true, shopName: '前のお店', billingApproved: true, legalNotice: true })))
  render(<ConnectionsScreen />)
  expect(await screen.findByText(/このアカウントは、別のお店（前のお店）と連携しています。別のアカウントを選んでください/)).toBeTruthy()
  expect((await button('連携する') as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByText('LINE のショッピングを公開する')).toBeNull()
})

it('準備中の時は、つなぐを押せない', async () => {
  h.query = `shopify_link=${LINK}`
  render(<ConnectionsScreen />)
  expect((await button('連携する') as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('いまは連携できません。時間をおいて、もう一度開いてください。')).toBeTruthy()
})

it('Shopify の画面で連携済みの時は、そのアカウントに替えて窓を出す', async () => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('musubo-account:acc-2')))
  h.query = `shopify_open=${Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
  h.shopify.mockImplementation(() => ok(shop({ ready: true, connected: true, shopName: '見本の店', billingApproved: true, legalNotice: true })))
  render(<ConnectionsScreen />)
  await waitFor(() => expect(h.pick).toHaveBeenCalledWith('acc-2'))
  expect(await screen.findByText(/見本の店 と連携しています/)).toBeTruthy()
  cleanup(); h.pick.mockClear()
  h.query = 'shopify_open=0000000000000000'
  render(<ConnectionsScreen />)
  expect(await screen.findByText(/連携しているアカウントが見つかりません/)).toBeTruthy()
  expect(h.pick).not.toHaveBeenCalled()
})

it('承認の画面から戻った時は、自分のお店を「別のお店」と言わず、承認へ進める', async () => {
  h.query = `shopify_link=${LINK}`
  h.shopify.mockImplementation(() => ok(shop({ ready: true, connected: true, shopName: '見本の店', adminUrl: 'https://mihon.myshopify.com/admin', billingUrl: 'https://admin.shopify.com/approve' })))
  render(<ConnectionsScreen />)
  expect(await screen.findByText('見本の店 と連携しています。')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Shopify で承認する' })).toBeTruthy()
})

it('ログインの直後でアカウントが選ばれていない時は、先頭で窓を始める', async () => {
  h.selected.id = null
  h.query = `shopify_link=${LINK}`
  render(<ConnectionsScreen />)
  await waitFor(() => expect(h.pick).toHaveBeenCalledWith('acc-1'))
})

it('状態を読めない時は、窓を消さずに読み直せる', async () => {
  h.query = `shopify_link=${LINK}`
  h.shopify.mockRejectedValue(new Error('down'))
  render(<ConnectionsScreen />)
  expect(await screen.findByRole('dialog', { name: 'Shopify と連携する' })).toBeTruthy()
  expect(await screen.findByText('読み込めませんでした')).toBeTruthy()
})
