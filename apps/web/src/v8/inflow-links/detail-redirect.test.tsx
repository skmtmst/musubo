// @vitest-environment happy-dom
/* 別リンクへ送っている経路の見え方・解除・送り先の選び方。詳細の画面を丸ごと動かして確かめる。 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const fx = vi.hoisted(() => ({ update: vi.fn(), role: 'owner', search: 'id=front', routes: [] as Array<Record<string, unknown>> }))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), useSearchParams: () => new URLSearchParams(fx.search) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'shibuya', accounts: [{ id: 'shibuya', name: '渋谷店' }] }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, entryRoutes: { ...actual.api.entryRoutes, update: fx.update } } }
})
import Detail from './detail'
import { referralUrl } from './qr-dialog'

const route = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, refCode: id, urlSlug: `${id}-new`, genre: null, name, tagId: null, scenarioId: null,
  redirectUrl: null, poolId: null, introTemplateId: null, runAccountFriendAddScenarios: true, isActive: true, couponEnabled: false, lineAccountId: 'shibuya',
  createdAt: '2026-09-01T09:00:00.000+09:00', updatedAt: '2026-09-01T09:00:00.000+09:00', ...more })
const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  forgetStaffIdentity()
  fx.role = 'owner'
  fx.search = 'id=front'
  fx.update.mockReset().mockImplementation(async (id: string, body: object) => ({ success: true, data: { ...fx.routes.find(item => item.id === id), ...body } }))
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), 'http://worker.test')
    if (pathname === '/api/staff/me') return json({ id: 'me', role: fx.role === 'viewer' ? 'staff' : fx.role, readOnly: fx.role === 'viewer', roleBundle: fx.role === 'viewer' ? 'view_only' : undefined, permissionKeys: [], permissionViewKeys: ['/inflow-links'] })
    if (pathname === '/api/entry-routes') return json(fx.routes)
    if (pathname.endsWith('/funnel')) return json({ click_count: 0, friend_add_count: 0, form_submission_count: 0, cv_count: 0 })
    const one = fx.routes.find(item => pathname === `/api/entry-routes/${item.id}`)
    if (one) return json(one)
    if (pathname.startsWith('/api/analytics/ref/')) return json({ friends: [] })
    return json([])
  })
})
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.unstubAllGlobals() })

const band = () => screen.findByRole('note', { name: '別リンクへの転送' })
const openRedirect = async (item = '別リンクへ送る') => {
  const opener = await screen.findByRole('button', { name: 'この経路の操作' })
  await waitFor(() => expect(opener.getAttribute('aria-disabled')).not.toBe('true'))
  fireEvent.click(opener)
  fireEvent.click(await screen.findByRole('menuitem', { name: item }))
  return screen.findByRole('alertdialog')
}
const openPicker = async (dialog: HTMLElement) => {
  fireEvent.click(within(dialog).getByRole('button', { name: '転送先のリンク' }))
  return screen.findByRole('dialog', { name: '転送先のリンクを選ぶ' })
}

describe('送っている時の見え方', () => {
  it.each([['元の末尾', 'insta'], ['今の末尾', 'insta-new']])('%s で保存されていても、送り先の名前を出す', async (_label, slug) => {
    fx.routes = [route('front', '店頭', { redirectUrl: referralUrl(slug) }), route('insta', 'Instagram')]
    render(<Detail />)
    const notice = await band()
    expect(notice.textContent).toContain('別リンクへ送っています（Instagram）')
    expect(notice.textContent).toContain('「Instagram」の友だち追加へ進み')
  })

  it('送っていない経路には何も出さない', async () => {
    fx.routes = [route('front', '店頭'), route('insta', 'Instagram')]
    render(<Detail />)
    await screen.findByRole('button', { name: 'QRを保存' })
    expect(screen.queryByRole('note', { name: '別リンクへの転送' })).toBeNull()
  })

  it('友だち追加URLではないページは、そのURLを出す', async () => {
    fx.routes = [route('front', '店頭', { redirectUrl: 'https://shop.example.com/sale' })]
    render(<Detail />)
    expect((await band()).textContent).toContain('別のページへ送っています（https://shop.example.com/sale）')
  })

  it('消えた経路へ送っている時は、名前を確認できないと出す', async () => {
    fx.routes = [route('front', '店頭', { redirectUrl: referralUrl('gone') })]
    render(<Detail />)
    expect((await band()).textContent).toContain('送り先の名前を確認できません')
  })

  it.each([
    ['受付を止めている', { isActive: false }, '受付を止めているため、いまは送っていません'],
    ['クーポンを渡す', { couponEnabled: true, couponAssetId: 'c1' }, 'クーポンを渡すURLのため、いまは送っていません'],
  ])('%s経路では、送っていると言わない', async (_label, more, text) => {
    fx.routes = [route('front', '店頭', { redirectUrl: referralUrl('insta'), ...more }), route('insta', 'Instagram')]
    render(<Detail />)
    const notice = await band()
    expect(notice.textContent).toContain(text)
    expect(notice.textContent).not.toContain('送っています（')
  })

  it('送り先が止まっている時は、友だち追加できないと知らせる', async () => {
    fx.routes = [route('front', '店頭', { redirectUrl: referralUrl('insta') }), route('insta', 'Instagram', { isActive: false })]
    render(<Detail />)
    expect((await band()).textContent).toContain('「Instagram」は受付を止めているため、いまは友だち追加できません')
  })
})

describe('解除', () => {
  beforeEach(() => { fx.routes = [route('front', '店頭', { redirectUrl: referralUrl('insta') }), route('insta', 'Instagram')] })
  const ask = async () => {
    fireEvent.click(within(await band()).getByRole('button', { name: '送るのをやめる' }))
    return screen.findByRole('dialog', { name: '「店頭」から別リンクへ送るのをやめますか？' })
  }

  it('お客さまに起きることを確かめてから、送り先だけを空にする', async () => {
    render(<Detail />)
    const dialog = await ask()
    expect(dialog.textContent).toContain('このURLやQRコードを開いたお客さまは、「Instagram」ではなく「店頭」の友だち追加へ進みます。')
    expect(fx.update).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '送るのをやめる' }))
    await waitFor(() => expect(screen.queryByRole('note', { name: '別リンクへの転送' })).toBeNull())
    expect(fx.update).toHaveBeenCalledExactlyOnceWith('front', { redirectUrl: null })
  })

  it('失敗したら窓に理由を残し、送っている表示のままもう一度試せる', async () => {
    fx.update.mockRejectedValueOnce(new ApiError(503, 'down'))
    render(<Detail />)
    const dialog = await ask()
    const confirm = within(dialog).getByRole('button', { name: '送るのをやめる' })
    fireEvent.click(confirm)
    await within(dialog).findByRole('alert')
    expect((await band()).textContent).toContain('Instagram')
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.queryByRole('note', { name: '別リンクへの転送' })).toBeNull())
    expect(fx.update).toHaveBeenCalledTimes(2)
  })

  it('閲覧のみの人には表示だけ見せ、解除は理由つきで止める', async () => {
    fx.role = 'viewer'
    render(<Detail />)
    const button = within(await band()).getByRole('button', { name: '送るのをやめる' })
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'))
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fx.update).not.toHaveBeenCalled()
  })
})

describe('送り先の選び方', () => {
  it('こちらへ戻ってくる経路と、受付を止めている経路は選べない', async () => {
    fx.routes = [route('front', '店頭'), route('insta', 'Instagram', { redirectUrl: referralUrl('line-ad') }), route('line-ad', '広告', { redirectUrl: referralUrl('front-new') }),
      route('stopped', '前のチラシ', { isActive: false }), route('web', 'ホームページ')]
    render(<Detail />)
    const picker = await openPicker(await openRedirect())
    const option = (name: string) => within(picker).getByRole('radio', { name }) as HTMLInputElement
    expect(option('Instagram（insta-new）').disabled).toBe(true)
    expect(option('広告（line-ad-new）').disabled).toBe(true)
    expect(option('前のチラシ（stopped-new）').disabled).toBe(true)
    expect(option('ホームページ（web-new）').disabled).toBe(false)
    expect(picker.textContent).toContain('送り合いになるため選べません')
    expect(picker.textContent).toContain('受付を止めているため選べません')
  })

  it('選んだ送り先の名前で、お客さまに起きることを1文で伝える', async () => {
    fx.routes = [route('front', '店頭'), route('web', 'ホームページ')]
    render(<Detail />)
    const dialog = await openRedirect()
    expect(dialog.textContent).toContain('送ると、次のことが起きます')
    const picker = await openPicker(dialog)
    fireEvent.click(within(picker).getByRole('radio', { name: 'ホームページ（web-new）' }))
    fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
    await waitFor(() => expect(dialog.textContent).toContain('このURLやQRコードを開いたお客さまは、「ホームページ」の友だち追加へ進みます。'))
    fireEvent.click(within(dialog).getByRole('button', { name: '別のリンクへ送る' }))
    await waitFor(() => expect(fx.update).toHaveBeenCalledExactlyOnceWith('front', { redirectUrl: referralUrl('web') }))
    expect((await band()).textContent).toContain('別リンクへ送っています（ホームページ）')
  })

  it('サーバーが送り先を断った時は、その理由を窓に出す', async () => {
    fx.update.mockRejectedValueOnce(new ApiError(409, '送り先がこのURLへ戻ってきます。別の送り先を選んでください'))
    fx.routes = [route('front', '店頭'), route('web', 'ホームページ')]
    render(<Detail />)
    const dialog = await openRedirect()
    const picker = await openPicker(dialog)
    fireEvent.click(within(picker).getByRole('radio', { name: 'ホームページ（web-new）' }))
    fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '別のリンクへ送る' }))
    expect(await within(dialog).findByText(/送り先がこのURLへ戻ってきます/)).toBeTruthy()
  })

  it('もう送っている経路のメニューは「送り先を変える」になる', async () => {
    fx.routes = [route('front', '店頭', { redirectUrl: referralUrl('insta') }), route('insta', 'Instagram')]
    render(<Detail />)
    await band()
    expect(await openRedirect('送り先を変える')).toBeTruthy()
  })

  it('クーポンを渡す経路では、効かない「別リンクへ送る」を選ばせない', async () => {
    fx.routes = [route('front', '店頭', { couponEnabled: true, couponAssetId: 'c1' }), route('web', 'ホームページ')]
    render(<Detail />)
    const dialog = await openRedirect('受付を止める')
    expect((within(dialog).getByRole('radio', { name: /別の友だち追加URLへ送る/ }) as HTMLInputElement).disabled).toBe(true)
    expect(dialog.textContent).toContain('クーポンを渡すURLは、別のリンクへ送れません。')
  })
})

it('今の末尾を付けた ref でも、同じ経路の詳細が開く', async () => {
  fx.search = 'ref=insta-new'
  fx.routes = [route('front', '店頭'), route('insta', 'Instagram')]
  render(<Detail />)
  expect(await screen.findByRole('heading', { level: 1, name: 'Instagram' })).toBeTruthy()
})
