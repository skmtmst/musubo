// @vitest-environment happy-dom
import { currentListLocation } from '@/components/shared/list-url-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  list: vi.fn(), stats: vi.fn(), redemptions: vi.fn(), revoke: vi.fn(), stop: vi.fn(), resume: vi.fn(), remove: vi.fn(), push: vi.fn(),
  account: { id: 'account-1' as string | null }, role: { value: 'owner' as unknown },
}))
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) => <a href={href} className={className}>{children}</a>,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: fx.push, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/coupons',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [{ id: 'account-1', name: '本店' }], selectedAccountId: fx.account.id, loading: false }),
  useOptionalAccount: () => ({ selectedAccountId: fx.account.id }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => fx.role.value,
  canManageRole: (r: string | null | undefined) => r === 'owner' || r === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error { status = 0 },
  api: {
    broadcastMessageAssets: { list: fx.list, delete: fx.remove, folders: { list: () => Promise.resolve({ success: true, data: [] }) } },
    coupons: { stats: fx.stats, redemptions: fx.redemptions, revoke: fx.revoke, stop: fx.stop, resume: fx.resume },
  },
}))

import CouponsListV8 from './list'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'

const coupon = (patch: Record<string, unknown> = {}) => ({
  id: 'c1', lineAccountId: 'account-1', kind: 'coupon', name: 'はじめてのご来店 20%引き', status: 'published', hasDraft: false, publishedVersion: 1, draftRevision: 0, folderId: null,
  payload: { couponType: 'discount', discount: { mode: 'percent', percent: 20 }, startsAt: '2026-12-01T00:00', endsAt: '2026-12-31T23:59' },
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...patch,
})
async function renderList() {
  await act(async () => { render(<><CouponsListV8 /><ToastHost /></>) })
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve() })
}
const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement
const openMenu = (name: string) => fireEvent.click(screen.getByRole('button', { name: `${name}の操作` }))

beforeEach(() => {
  window.history.replaceState(null, '', '/coupons')
  fx.account.id = 'account-1'; fx.role.value = verifiedStaffRole('owner')
  for (const mock of [fx.list, fx.stats, fx.redemptions, fx.revoke, fx.stop, fx.resume, fx.remove, fx.push]) mock.mockReset()
  fx.list.mockResolvedValue({ success: true, data: [
    coupon(),
    coupon({ id: 'c2', name: 'デザート 1品プレゼント', payload: { couponType: 'present', startsAt: '2026-12-10T00:00', endsAt: '2027-01-10T23:59' } }),
    coupon({ id: 'c3', name: '新年のドリンク 1杯無料', status: 'draft', publishedVersion: 0, payload: { couponType: 'free', startsAt: '2027-01-01T00:00', endsAt: '2027-01-07T23:59' } }),
    coupon({ id: 'c4', name: '昔のクーポン', payload: { description: '以前の作り', startsAt: '2026-01-01T00:00', endsAt: '2026-06-30T23:59' } }),
  ] })
  fx.stats.mockResolvedValue({ success: true, data: {
    c1: { receivedCount: 128, usedCount: 37, stoppedAt: null }, c2: { receivedCount: 1200, usedCount: 0, stoppedAt: '2026-12-04T10:00:00.000+09:00' },
    c3: { receivedCount: 0, usedCount: 0, stoppedAt: null }, c4: { receivedCount: null, usedCount: 5, stoppedAt: null },
  } })
  fx.redemptions.mockResolvedValue({ success: true, data: { items: [
    { id: 'u1', friendId: 'f1', friendName: '山田', pictureUrl: null, usedAt: '2026-12-02T04:40:00.000Z', revokedAt: null },
    { id: 'u2', friendId: 'f2', friendName: '佐藤', pictureUrl: null, usedAt: '2026-12-01T04:40:00.000Z', revokedAt: '2026-12-01T05:00:00.000Z' },
  ], nextOffset: null } })
})
afterEach(() => { cleanup(); clearToastsForTest() })

describe('クーポンの一覧（独立した画面）', () => {
  it('題はクーポンで、テンプレートのタブを持たない。クーポンだけを選んでいるアカウントで読む', async () => {
    await renderList()
    expect(screen.getByRole('heading', { name: 'クーポン' })).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(fx.list).toHaveBeenCalledWith({ accountId: 'account-1', kind: 'coupon' })
    expect(screen.getAllByRole('link', { name: 'クーポンを作る' })[0].getAttribute('href')).toBe('/coupons/edit')
  })

  it('タイプ・使える期間・配った数・使われた数・状態を出す。下書きと数えられない分は「—」', async () => {
    await renderList()
    await waitFor(() => expect(within(row('はじめてのご来店 20%引き')).getByText('128 人')).toBeTruthy())
    const cells = (name: string) => [...row(name).querySelectorAll('td:not([data-list-lead])')].slice(1, 6).map(cell => cell.textContent)
    expect(cells('はじめてのご来店 20%引き')).toEqual(['割引', '12/1〜12/31', '128 人', '37 回', '公開中'])
    expect(cells('デザート 1品プレゼント')).toEqual(['プレゼント', '12/10〜1/10', '1,200 人', '0 回', '停止中'])
    expect(cells('新年のドリンク 1杯無料')).toEqual(['無料', '1/1〜1/7', '—', '—', '下書き'])
    expect(cells('昔のクーポン')).toEqual(['—', '1/1〜6/30', '—', '5 回', '公開中'])
    expect(within(row('はじめてのご来店 20%引き')).getByRole('link', { name: 'はじめてのご来店 20%引き' }).getAttribute('href')).toBe('/coupons/edit?id=c1')
  })

  it('数が取れなくても一覧は出す', async () => {
    fx.stats.mockRejectedValue(new Error('offline'))
    await renderList()
    expect([...row('はじめてのご来店 20%引き').querySelectorAll('td:not([data-list-lead])')].slice(3, 6).map(cell => cell.textContent)).toEqual(['—', '—', '公開中'])
  })

  it('URL の検索語を表示し、入力を URL に保存する', async () => {
    window.history.replaceState(null, '', '/coupons?q=プレゼント')
    await renderList()
    const search = await screen.findByPlaceholderText('クーポンを探す')
    expect(search).toHaveProperty('value', 'プレゼント')
    expect(screen.queryByText('はじめてのご来店 20%引き')).toBeNull()
    fireEvent.change(search, { target: { value: '来店' } })
    await waitFor(() => expect(new URLSearchParams(currentListLocation().search).get('q')).toBe('来店'))
  })

  it('0件のときは決めた文と「最初のクーポンを作る」を出す', async () => {
    fx.list.mockResolvedValue({ success: true, data: [] })
    await renderList()
    expect(screen.getByText('まだクーポンがありません')).toBeTruthy()
    expect(screen.getByText('クーポンを作ると、配信・友だちQRコード・リッチメニューからお客さまに渡せます。')).toBeTruthy()
    expect(screen.getByRole('link', { name: '最初のクーポンを作る' }).getAttribute('href')).toBe('/coupons/edit')
  })

  it('公開を止める前に受け取り済みの人数と期間を確かめ、確定したときだけ止める。停止中は配れず、再開できる', async () => {
    fx.stop.mockResolvedValue({ success: true, data: { stoppedAt: '2026-12-04T10:00:00.000+09:00' } })
    fx.resume.mockResolvedValue({ success: true, data: { stoppedAt: null } })
    await renderList()
    await waitFor(() => expect(within(row('はじめてのご来店 20%引き')).getByText('128 人')).toBeTruthy())
    openMenu('はじめてのご来店 20%引き')
    fireEvent.click(screen.getByRole('menuitem', { name: '公開を止める' }))
    const dialog = await screen.findByRole('dialog', { name: 'このクーポンの公開を止めますか？' })
    expect(dialog.textContent).toContain('受け取り済み：128 人')
    expect(dialog.textContent).toContain('使える期間：12/1〜12/31')
    expect(dialog.textContent).toContain('受け取り済みの人は、期限まで今までどおり使えます')
    expect(fx.stop).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '公開を止める' })) })
    expect(fx.stop).toHaveBeenCalledWith('c1')
    expect(fx.stats).toHaveBeenCalledTimes(2)
    openMenu('デザート 1品プレゼント')
    expect(screen.getByRole('menuitem', { name: '一斉配信で使う' }).getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '公開を再開する' })) })
    expect(fx.resume).toHaveBeenCalledWith('c2')
  })

  it('下書きには公開を止める・再開するを出さない', async () => {
    await renderList()
    openMenu('新年のドリンク 1杯無料')
    expect(screen.queryByRole('menuitem', { name: '公開を止める' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '公開を再開する' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: '使用の履歴' })).toBeTruthy()
  })

  it('使用の履歴を開き、取り消しは確認のあとだけ行う。取り消し済みには操作を出さない', async () => {
    fx.revoke.mockResolvedValue({ success: true, data: { id: 'u1', expired: false } })
    await renderList()
    openMenu('はじめてのご来店 20%引き')
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '使用の履歴' })) })
    const drawer = await screen.findByRole('dialog', { name: '使用の履歴' })
    await within(drawer).findByText('山田')
    expect(fx.redemptions).toHaveBeenCalledWith('c1', 0)
    expect(within(drawer).getByText('取り消し済み')).toBeTruthy()
    expect(within(drawer).getAllByRole('button', { name: '取り消す' })).toHaveLength(1)
    fireEvent.click(within(drawer).getByRole('button', { name: '取り消す' }))
    const confirm = await screen.findByRole('alertdialog', { name: 'この使用を取り消しますか？' })
    expect(confirm.textContent).toContain('使ったときに付けたタグ・スコアは戻りません')
    expect(fx.revoke).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: '取り消す' })) })
    expect(fx.revoke).toHaveBeenCalledWith('c1', 'u1')
    expect(fx.redemptions).toHaveBeenCalledTimes(2)
  })

  it('閲覧のみの人には、変える操作を隠さず押せない形で出す。履歴は読める', async () => {
    fx.role.value = verifiedStaffRole('viewer')
    await renderList()
    expect(within(row('はじめてのご来店 20%引き')).queryByRole('link')).toBeNull()
    openMenu('はじめてのご来店 20%引き')
    for (const label of ['編集する', '一斉配信で使う', '公開を止める', '削除する']) expect(screen.getByRole('menuitem', { name: label }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('menuitem', { name: '使用の履歴' }).getAttribute('aria-disabled')).not.toBe('true')
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '使用の履歴' })) })
    const drawer = await screen.findByRole('dialog', { name: '使用の履歴' })
    await within(drawer).findByText('山田')
    expect((within(drawer).getByRole('button', { name: '取り消す' }) as HTMLButtonElement).disabled || within(drawer).getByRole('button', { name: '取り消す' }).getAttribute('aria-disabled') === 'true').toBe(true)
  })

  it('公開を止める・再開するはオーナーか管理者だけ。編集できる担当者には灰色と理由で出し、まとめても押せない', async () => {
    fx.role.value = verifiedStaffRole('staff', ['/templates'])
    await renderList()
    openMenu('はじめてのご来店 20%引き')
    expect(screen.getByRole('menuitem', { name: '編集する' }).getAttribute('aria-disabled')).not.toBe('true')
    expect(screen.getByRole('menuitem', { name: '公開を止める' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: '公開を止める' }))
    expect(screen.queryByRole('dialog', { name: 'このクーポンの公開を止めますか？' })).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('checkbox', { name: 'はじめてのご来店 20%引きを選ぶ' }))
    const bulkStop = within(screen.getByRole('region', { name: '選択中のまとめ操作' })).getByRole('button', { name: '公開を止める' })
    expect(bulkStop.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(bulkStop)
    expect(screen.queryByText(/件を公開を止める/)).toBeNull()
    expect(fx.stop).not.toHaveBeenCalled()
  })
})
