// @vitest-environment happy-dom
/*
 * 予約メニュー作成・編集の続き処理と未保存判定の検証。
 * - メニュー作成後に担当保存だけ失敗したら、再試行では担当だけを送る（メニュー更新や公開取り消しをしない）
 * - 編集時に設備をすべて解除したら、空の設備一覧も保存する
 * - 画面を開いただけでは未保存状態にしない（受付の日数・時間の欄）
 */
import React from 'react'
import { ApiError } from '@/lib/api'
import { pickEntities } from '@/components/shared/entity-picker-test-helpers'
import buttonStyles from '@/components/shared/button.module.css'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ menu: null as string | null, push: vi.fn(), crumbs: [] as unknown[] }))
const net = vi.hoisted(() => ({
  createMenu: vi.fn(), updateMenu: vi.fn(), putStaffMenus: vi.fn(), saveMenuResources: vi.fn(), folders: vi.fn(),
  menus: [] as unknown[],
  matrix: [] as unknown[],
  paymentMode: 'online' as string,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.menu ? `menu=${nav.menu}` : ''),
  usePathname: () => '/booking/menus/new',
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a', selectedAccount: null }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: (crumbs: unknown[]) => { nav.crumbs = crumbs } }))
vi.mock('./lib/edit-permission', () => ({ useBookingEdit: () => true }))
vi.mock('@/lib/use-feature-access', () => ({ usePermissionAccess: () => true }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('./menu-version-history', () => ({ default: () => null }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, folders: { list: net.folders }, tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) } },
    bookingApi: {
      ...actual.bookingApi,
      listMenus: async () => ({ menus: net.menus }),
      listStaff: async () => ({ staff: [{ id: 's1', name: '高田', display_name: '高田', role: 'トリマー', is_active: 1, is_designation_optional: 0 }] }),
      getSettings: async () => ({ success: true, data: { exceptions: [], businessHours: [] } }),
      listResources: async () => ({ success: true, data: { resources: [{ id: 'r1', name: '台1', capacity: 1, isActive: true }] } }),
      listStaffMenusBulk: async () => ({ staff: [{ staff_id: 's1', matrix: net.matrix }] }),
      getStaffMenus: async () => ({ matrix: [] }),
      createMenu: (...args: unknown[]) => net.createMenu(...args),
      updateMenu: (...args: unknown[]) => net.updateMenu(...args),
      putStaffMenus: (...args: unknown[]) => net.putStaffMenus(...args),
      saveMenuResources: (...args: unknown[]) => net.saveMenuResources(...args),
      getPaymentConfig: async () => ({ success: true, data: { mode: net.paymentMode, provider: net.paymentMode === 'onsite' ? 'onsite' : 'stripe', holdMinutes: 10, keyConfigured: true, testMode: true } }),
    },
  }
})
vi.mock('@/lib/api/helpers/booking-payment-admin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/helpers/booking-payment-admin')>()
  return {
    ...actual,
    bookingPaymentAdminApi: {
      ...actual.bookingPaymentAdminApi,
      connection: async () => ({ success: true, data: { connected: net.paymentMode !== 'onsite', testMode: true, accountIdTail: null, connectedAt: null, dashboardUrl: null } }),
      menuOverrides: async () => ({ success: true, data: { menus: [] } }),
    },
  }
})

const { default: MenuFormV8 } = await import('./menu-form')

const menu = (over: Record<string, unknown> = {}) => ({
  id: 'm1', name: 'カット', category_label: null, description: null, duration_minutes: 60, base_price: 3000,
  price_mode: 'fixed', concurrent_capacity: 1, buffer_after_minutes: 0, booking_window_days: 30,
  cutoff_hours_before: 2, cancel_deadline_hours_before: 24, intake_question: null, auto_tag_id: null,
  is_active: 1, sort_order: 1, version: 3, assigned_staff: [], assigned_resources: [], ...over,
})

beforeEach(() => {
  nav.menu = null
  net.menus = []
  net.matrix = []
  for (const fn of [net.createMenu, net.updateMenu, net.putStaffMenus, net.saveMenuResources, net.folders, nav.push]) fn.mockReset()
  net.folders.mockResolvedValue({ success: true, data: [{ id: 'regular', name: '定番', color: '#2563eb' }, { id: 'special', name: '特別', color: '#16a34a' }] })
})
afterEach(cleanup)

const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() }) }

describe('予約メニューの作成・編集の続き処理と未保存判定', () => {
  it('メニュー作成後に担当だけ失敗したら、やり直しは担当だけを送る（更新や公開取り消しをしない）', async () => {
    net.createMenu.mockImplementation(async () => { net.menus = [menu({ id: 'new-1', version: 1 })]; return { id: 'new-1' } })
    net.putStaffMenus.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ ok: true })
    render(<MenuFormV8 />)
    await settle()
    fireEvent.change(screen.getByPlaceholderText('例：トリミング（小型犬）'), { target: { value: 'カット' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /高田/ }))
    const publish = () => screen.getAllByRole('button').find((b) => b.className.includes('primary') || b.textContent?.includes('公開')) as HTMLButtonElement
    await act(async () => { publish().click() })
    await settle()
    expect(net.createMenu).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/一部の担当・設備を保存できませんでした/)).toBeTruthy()
    await act(async () => { publish().click() })
    await settle()
    expect(net.createMenu).toHaveBeenCalledTimes(1)
    expect(net.updateMenu).not.toHaveBeenCalled()
    expect(net.putStaffMenus).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/booking/menus?highlight=new-1'))
  })

  it('編集時に設備をすべて解除したら、空の設備一覧を保存する', async () => {
    nav.menu = 'm1'
    net.menus = [menu({ assigned_resources: [{ resourceId: 'r1', quantity: 1 }] })]
    net.matrix = [{ menu_id: 'm1', name: 'カット', is_offered: 1, override_duration_minutes: null, override_price: null }]
    net.updateMenu.mockResolvedValue({ version: 4 })
    net.saveMenuResources.mockResolvedValue({ data: { version: 5 } })
    render(<MenuFormV8 />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: '台1を外す' }))
    await act(async () => { screen.getByRole('button', { name: /変更を保存する/ }).click() })
    await settle()
    expect(net.saveMenuResources).toHaveBeenCalledWith('a', 'm1', expect.objectContaining({ resources: [] }))
  })

  it('開いただけでは未保存状態にしない（ページ離脱を止めない）', async () => {
    nav.menu = 'm1'
    net.menus = [menu()]
    net.matrix = [{ menu_id: 'm1', name: 'カット', is_offered: 1, override_duration_minutes: null, override_price: null }]
    render(<MenuFormV8 />)
    await settle()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })
})

// V8 のキャンセルも、リンクと同じ未保存確認を通る。
it('入力した後のキャンセルでは移動を止め、続けると入力を残す', async () => {
  render(<MenuFormV8 />)
  await settle()
  fireEvent.change(screen.getByPlaceholderText('例：トリミング（小型犬）'), {target: {value: '編集中'}})
  fireEvent.click(screen.getByRole('button', {name: 'キャンセル'}))
  expect(screen.getByText('保存していない変更があります')).toBeTruthy()
  expect(nav.push).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name: '編集を続ける'}))
  expect((screen.getByPlaceholderText('例：トリミング（小型犬）') as HTMLInputElement).value).toBe('編集中')
})

it('担当の一覧に新しいメニューがまだなくても、割当を明示して保存する', async () => {
  net.createMenu.mockImplementation(async () => { net.menus = [menu({id: 'new-1', version: 1})]; return {id: 'new-1'} })
  net.putStaffMenus.mockResolvedValue({ok: true})
  render(<MenuFormV8 />)
  await settle()
  fireEvent.change(screen.getByPlaceholderText('例：トリミング（小型犬）'), {target: {value: 'カット'}})
  fireEvent.click(screen.getByRole('checkbox', {name: /高田/}))
  fireEvent.click(screen.getByRole('button', {name: '保存して公開'}))
  await settle()
  expect(net.putStaffMenus).toHaveBeenCalledWith('a', 's1', expect.arrayContaining([expect.objectContaining({menu_id: 'new-1', is_offered: true})]))
})


it('決済をつないでいない店は、お支払いの段を押せない形にせず「お支払いをつなぐ」の1行だけ出す', async () => {
  net.paymentMode = 'onsite'
  render(<MenuFormV8 />)
  await settle()
  expect(await screen.findByRole('link', { name: /お支払いをつなぐ/ })).toBeTruthy()
  expect(screen.queryByRole('radio', { name: /いつもの方法/ })).toBeNull()
  net.paymentMode = 'online'
})

it('担当は本物のチェック、設備は札＋選ぶ窓で選び、選択と解除を独立して保持する', async () => {
  render(<MenuFormV8 />)
  await settle()
  const staff = screen.getByRole('checkbox', { name: '高田', exact: true }) as HTMLInputElement
  expect(staff.checked).toBe(false)
  expect(screen.queryByRole('button', { name: '台1を外す' })).toBeNull()
  fireEvent.click(staff)
  fireEvent.click(screen.getByRole('button', { name: '使う設備：選択する' }))
  const picker = await screen.findByRole('dialog')
  fireEvent.click(within(picker).getByRole('checkbox', { name: '台1' }))
  fireEvent.click(within(picker).getByRole('button', { name: '選択する（1件）' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(staff.checked).toBe(true)
  expect(screen.getByRole('button', { name: '台1を外す' })).toBeTruthy()
  fireEvent.click(staff)
  expect(staff.checked).toBe(false)
  expect(screen.getByRole('button', { name: '台1を外す' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '台1を外す' }))
  expect(screen.queryByRole('button', { name: '台1を外す' })).toBeNull()
})

it('作成の道順は親のリンクだけを渡し、現在地を共通の題へ任せる', async () => {
  render(<MenuFormV8 />)
  await settle()
  expect(nav.crumbs).toEqual([
    { label: '予約', href: '/booking/bookings' },
    { label: '予約設定', href: '/booking/menus' },
  ])
})

it('メニュー固有ルールの操作と支払いは共通の部品で、選べない方法は押せない形にする', async () => {
  render(<MenuFormV8 />)
  await settle()
  const rules = screen.getByRole('button', { name: 'このメニューだけ変更する', exact: true })
  expect(rules.classList.contains(buttonStyles.button)).toBe(true)
  fireEvent.click(rules)
  expect(screen.getByRole('spinbutton', { name: '受付の締め切り（時間前）' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'お店のきまりに戻す', exact: true }))
  expect(screen.queryByRole('spinbutton', { name: '受付の締め切り（時間前）' })).toBeNull()
  expect(screen.getByRole('heading', { name: /^お支払い/ }).closest('[data-design-node="t0jk8p"]')).toBeTruthy()
  // 絵 CnV1I（B1）：決済がつながっている店は「いつもの方法／先払い／お店で払う／デポジット（一部）」の 4 つから選ぶ。
  const usual = await screen.findByRole('radio', { name: /いつもの方法/ }) as HTMLInputElement
  expect(usual.checked).toBe(true)
  fireEvent.click(screen.getByRole('radio', { name: /お店で払う/ }))
  expect((screen.getByRole('radio', { name: /お店で払う/ }) as HTMLInputElement).checked).toBe(true)
  expect(screen.getByRole('radio', { name: /先払い/ })).toBeTruthy()
  expect(screen.getByRole('radio', { name: /デポジット/ })).toBeTruthy()
})

vi.mock('@/lib/api/helpers/gap1', async original => {
 const actual=await original<typeof import('@/lib/api/helpers/gap1')>()
 return {...actual,bookingCalendarApi:{...actual.bookingCalendarApi,getMenuUrl:async()=>({data:{url:null,version:1}})}}
})
it('不正な会議URLがあるとメニュー本体も保存せず直し方を示す',async()=>{
 render(<MenuFormV8/>)
 await settle()
 fireEvent.change(screen.getByLabelText(/メニュー名/),{target:{value:'オンライン相談'}})
 fireEvent.click(screen.getByRole('radio',{name:/^オンライン/}))
 fireEvent.change(screen.getByLabelText('メニューの固定の URL'),{target:{value:'http://zoom.us/j/test'}})
 await act(async()=>{screen.getByRole('button',{name:/公開/}).click()})
 expect(net.createMenu).not.toHaveBeenCalled()
 expect(nav.push).not.toHaveBeenCalled()
 expect(screen.getAllByText(/https:\/\/ で始まる URL/).length).toBeGreaterThan(0)
})

it('見せる相手だけを変更して離脱しようとしたときも未保存確認を出す', async () => {
  const { verifiedStaffRole } = await import('@/test-utils/verified-staff-role')
  const { forgetStaffIdentity } = await import('@/lib/staff-identity-state')
  verifiedStaffRole('owner')
  try {
    nav.menu = 'm1'
    net.menus = [menu({ id: 'm1', audience_mode: 'all', audience_tag_ids_json: null })]
    render(<MenuFormV8 />)
    await settle()
    fireEvent.click(screen.getByRole('radio', { name: 'タグが付いた人だけに見せる' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(screen.getByText('保存していない変更があります')).toBeTruthy()
    expect(nav.push).not.toHaveBeenCalled()
  } finally {
    forgetStaffIdentity()
  }
})

async function openFolderForm(folderId: string | null) {
  net.paymentMode = 'onsite'
  nav.menu = 'm1'
  net.menus = [menu({ folder_id: folderId })]
  net.matrix = [{ menu_id: 'm1', name: 'カット', is_offered: 1, override_duration_minutes: null, override_price: null }]
  net.updateMenu.mockImplementation(async (_account, _id, _version, body) => {
    net.menus = [menu({ ...body, folder_id: body.folder_id, version: 4 })]
    return { version: 4 }
  })
  net.putStaffMenus.mockResolvedValue({ ok: true })
  net.saveMenuResources.mockResolvedValue({ success: true, data: { version: 4 } })
  render(<MenuFormV8 />)
  await settle()
  await waitFor(() => expect(screen.getByRole('button', { name: '予約メニューのフォルダ' }).hasAttribute('disabled')).toBe(false))
}
async function chooseFolder(name: string) {
  fireEvent.click(screen.getByRole('button', { name: '予約メニューのフォルダ' }))
  fireEvent.click(within(await screen.findByRole('option', { name, exact: true })).getByRole('button'))
  await settle()
}
function leavesUnsaved() {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

describe('予約メニューフォームのフォルダ保存', () => {
  it('フォルダだけの変更を未保存とし、元へ選び直すと解除する', async () => {
    await openFolderForm('regular')
    expect(leavesUnsaved()).toBe(false)
    await chooseFolder('特別')
    expect(leavesUnsaved()).toBe(true)
    await chooseFolder('定番')
    expect(leavesUnsaved()).toBe(false)
    expect(net.updateMenu).not.toHaveBeenCalled()
    expect(net.folders).toHaveBeenCalledWith('booking_menu', 'a')
  })
  it.each([['特別', 'special'], ['未分類', null]])('選んだ%sをfolder_idへ保存する', async (label, expected) => {
    await openFolderForm('regular')
    await chooseFolder(label!)
    expect(leavesUnsaved()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /変更を保存する/ }))
    await waitFor(() => expect(net.updateMenu).toHaveBeenCalledWith('a', 'm1', 3, expect.objectContaining({ folder_id: expected })))
    await waitFor(() => expect(leavesUnsaved()).toBe(false))
    expect(screen.getByRole('button', { name: '予約メニューのフォルダ' }).textContent).toContain(label!)
  })
  it('folder_invalidをフォルダ欄へ表示し、選んだ値と未保存状態を残す', async () => {
    await openFolderForm('regular')
    await chooseFolder('特別')
    const message = '同じLINE公式アカウントのフォルダを選び直してください'
    net.updateMenu.mockRejectedValueOnce(Object.assign(new ApiError(400, 'folder_invalid'), { fields: { folder_id: message } }))
    fireEvent.click(screen.getByRole('button', { name: /変更を保存する/ }))
    const field = screen.getByRole('button', { name: '予約メニューのフォルダ' })
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'))
    const reason = (field.getAttribute('aria-describedby') ?? '').split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ')
    expect(reason).toContain(message)
    expect(field.textContent).toContain('特別')
    expect(screen.queryByText('folder_invalid')).toBeNull()
    expect(nav.push).not.toHaveBeenCalled()
    expect(leavesUnsaved()).toBe(true)
  })
})
