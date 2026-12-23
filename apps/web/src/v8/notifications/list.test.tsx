// @vitest-environment happy-dom
/*
 * V8 通知（src/v8/notifications）の動きの試験。BEHAVIOR.md の主な動きを守る。
 * 未読が先・新しい順／行の右の行き先の言葉（EC連携は EC連携へ）／押すと既読にして移る／
 * タブは「すべて・未読・システム」で「すべて 6」の1つの文字／未読が無いと「すべて既読にする」は押せない／
 * 閲覧のみには既読の操作を出さない／LINE の鍵の知らせはそのアカウントの設定へ。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { NotificationCenterItem } from '@line-crm/shared'
import { formatDateTime } from '@/lib/format'

const push = vi.fn()
const fx = vi.hoisted(() => ({ query: '', role: 'owner' as string | null }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(fx.query),
}))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<object>()), useStaffRole: () => fx.role }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => undefined, usePageCrumbs: () => undefined }))

const markRead = vi.fn(() => Promise.resolve({ success: true }))
const markAllRead = vi.fn(() => Promise.resolve({ success: true }))
let items: NotificationCenterItem[] = []
let totalOverride: number | null = null
let listImpl: ((...args: unknown[]) => Promise<unknown>) | null = null
const list = vi.hoisted(() => vi.fn())
const readScopesOf = (rows: NotificationCenterItem[]) => {
  const scope = (count: number, key: string) => ({ before: '2026-08-26T00:00:00.000Z', maxRowId: 9, expectedCount: count, token: `${key}-${count}` })
  const unread = rows.filter((x) => !x.isRead)
  return { all: scope(unread.length, 'all'), error: scope(unread.filter((x) => x.category === 'error').length, 'error'), update: scope(unread.filter((x) => x.category === 'update').length, 'update') }
}
vi.mock('@/lib/api', () => ({
  api: {
    notifications: {
      center: {
        list: (...args: unknown[]) => {
          list(...args)
          if (listImpl) return listImpl(...args)
          const allCount = totalOverride ?? items.length
          return Promise.resolve({
            success: true,
            data: {
              items,
              counts: {
                all: allCount,
                error: items.filter((x) => x.category === 'error').length,
                update: items.filter((x) => x.category === 'update').length,
                unread: items.filter((x) => !x.isRead).length,
              },
              unreadCount: items.filter((x) => !x.isRead).length,
              readScopes: readScopesOf(items),
            },
          })
        },
        markRead: (...args: unknown[]) => markRead(...(args as [])),
        markAllRead: (...args: unknown[]) => markAllRead(...(args as [])),
      },
    },
  },
}))

import { ApiError } from '@/lib/api/transport/errors'
import NotificationsV8 from './list'

const item = (id: string, eventType: string, category: string, title: string, isRead: boolean, createdAt: string): NotificationCenterItem => ({
  id, eventType, category: category as NotificationCenterItem['category'], title, body: '', metadata: null, isRead, createdAt,
})

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  push.mockClear()
  markRead.mockClear()
  markAllRead.mockClear()
  list.mockClear()
  fx.query = ''
  fx.role = 'owner'
  totalOverride = null
  listImpl = null
  // 口は作成日の新しい順で返す（既読が混ざっていても）。
  items = [
    item('n-read', 'visual_qa.update', 'update', '既読の新しい版', true, '2026-08-25T00:00:00.000Z'),
    item('n-hook', 'account_health_webhook_delay', 'error', 'Webhook の遅れ', false, '2026-08-21T09:32:00.000Z'),
    item('n-ec', 'ec.import_failed', 'error', 'EC連携の取り込みが失敗', false, '2026-08-21T00:15:00.000Z'),
    item('n-mt', 'maintenance.scheduled', 'update', 'メンテナンス予定', true, '2026-08-12T00:00:00.000Z'),
  ]
})
afterEach(() => cleanup())

describe('V8 通知', () => {
  test('新しい通知は相対時刻と正確な日時を示し、日時が不正な通知も残す', async () => {
    const recent = new Date(Date.now() - 2 * 60 * 60_000).toISOString()
    items = [item('recent', 'test', 'update', '最近の通知', false, recent), item('invalid', 'test', 'update', '日時のない通知', true, 'invalid')]
    render(<NotificationsV8 />)
    const row = (await screen.findByText('最近の通知')).closest('li')!
    const time = within(row).getByText('2時間前')
    expect(time.getAttribute('title')).toBe(formatDateTime(recent, '日時不明'))
    const invalidRow = screen.getByText('日時のない通知').closest('li')!
    expect(within(invalidRow).getByText('日時不明').getAttribute('title')).toBe('日時不明')
  })

  test('統括からの通知は更新履歴と運用状態に戻り先を引き継ぐ', async () => {
    fx.query = 'from=hq'
    render(<NotificationsV8 />)
    const update = await screen.findByText('既読の新しい版')
    expect(update.closest('a')?.getAttribute('href')).toBe('/updates?from=hq')
    // 運用状態は運営が代理で入っている時だけ開く。店の人はお知らせ一覧へ（1204-1205 A34）。
    expect(screen.getByText('Webhook の遅れ').closest('a')?.getAttribute('href')).toBe('/updates?from=hq')
    expect(screen.getByText('EC連携の取り込みが失敗').closest('a')?.getAttribute('href')).toBe('/ec-commerce')
  })

  test('未読が先・新しい順。右の言葉は行き先どおり', async () => {
    render(<NotificationsV8 />)
    await screen.findByText('Webhook の遅れ')
    const rows = screen.getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Webhook の遅れ'),
      expect.stringContaining('EC連携の取り込みが失敗'),
      expect.stringContaining('既読の新しい版'),
      expect.stringContaining('メンテナンス予定'),
    ])
    // 店の人には「運用状態を開く」を出さない。
    expect(within(rows[0]).queryByText('運用状態を開く')).toBeNull()
    expect(within(rows[0]).getByText('詳細を見る')).toBeTruthy()
    expect(within(rows[1]).getByText('EC連携を開く')).toBeTruthy()
    expect(within(rows[2]).getByText('更新履歴を見る')).toBeTruthy()
    expect(within(rows[3]).getByText('詳細を見る')).toBeTruthy()
    for (const row of rows) {
      const link = row.querySelector('a')!
      expect(link.querySelectorAll('a')).toHaveLength(0)
      const cue = link.querySelector('[data-text-link-label="true"]')
      expect(cue).toBeTruthy()
      expect(cue?.querySelector('svg')).toBeTruthy()
    }
  })

  test('タブは「すべて・未読・システム」で「すべて 4」の1つの文字。アップデートのタブは無い', async () => {
    render(<NotificationsV8 />)
    expect(await screen.findByRole('tab', { name: 'すべて 4' })).toBeTruthy()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['すべて 4', '未読 2', 'システム 2'])
    expect(list).toHaveBeenLastCalledWith('account-a', { limit: 50, offset: 0 })
  })

  test.each([
    ['unread', { unread: true }, 'すべて既読にする', 'all'],
    ['system', { category: 'error' }, 'この分類をすべて既読にする', 'error'],
    // 前の URL の ?category=error はシステムとして読む。
    ['error', { category: 'error' }, 'この分類をすべて既読にする', 'error'],
  ])('?category=%s は口へ %o を送り、まとめて既読の範囲も合わせる', async (query, sent, label, scope) => {
    fx.query = `category=${query}`
    render(<NotificationsV8 />)
    await screen.findByText('Webhook の遅れ')
    expect(list).toHaveBeenLastCalledWith('account-a', { ...sent, limit: 50, offset: 0 })
    fireEvent.click(screen.getByRole('button', { name: label }))
    const dialog = await screen.findByRole('dialog')
    expect(markAllRead).not.toHaveBeenCalled()
    await waitFor(() => expect(within(dialog).getByText(/件を既読にします/)).toBeTruthy())
    fireEvent.click(within(dialog).getByRole('button', { name: 'すべて既読にする' }))
    await waitFor(() => expect(markAllRead).toHaveBeenCalledWith('account-a', scope, readScopesOf(items)[scope as 'all' | 'error']))
  })

  test.each(['viewer', null])('権限が %s の間は既読の操作を出さず、押しても既読にしない', async (role) => {
    fx.role = role
    render(<NotificationsV8 />)
    const title = await screen.findByText('Webhook の遅れ')
    expect(screen.queryByRole('button', { name: /すべて既読にする/ })).toBeNull()
    fireEvent.click(title.closest('a')!)
    expect(markRead).not.toHaveBeenCalled()
  })

  test.each([
    ['owner', 'アカウントを見る'],
    ['viewer', 'アカウントを見る'],
  ])('LINE の鍵の知らせはそのアカウントの設定へ。権限 %s は %s', async (role, label) => {
    fx.role = role
    const body = 'LINE Developersでチャネルシークレットを確かめ、アカウントの資格情報で入れ直してください。'
    items = [{ ...item('n-token', 'line_token_refresh_failed', 'error', 'LINEの接続情報を確認してください', false, '2026-08-25T00:00:00.000Z'), body }]
    render(<NotificationsV8 />)
    const title = await screen.findByText('LINEの接続情報を確認してください')
    expect(within(title.closest('li')!).getByText(body)).toBeTruthy()
    expect(title.closest('a')?.getAttribute('href')).toBe('/accounts/detail?id=account-a')
    expect(within(title.closest('li')!).getByText(label)).toBeTruthy()
  })

  test('EC連携の通知を押すと既読にして EC連携へ移る', async () => {
    render(<NotificationsV8 />)
    const title = await screen.findByText('EC連携の取り込みが失敗')
    fireEvent.click(title.closest('a')!)
    expect(title.closest('a')?.getAttribute('href')).toBe('/ec-commerce')
    await waitFor(() => expect(markRead).toHaveBeenCalledWith('n-ec', 'account-a'))
  })

  test('未読が無いと「すべて既読にする」は押せず、注記が替わる', async () => {
    items = items.map((x) => ({ ...x, isRead: true }))
    render(<NotificationsV8 />)
    expect(await screen.findByText('未読の通知はありません。')).toBeTruthy()
    expect((screen.getByRole('button', { name: /すべて既読にする/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

test.each(['owner', 'viewer', null])('未読の案内は権限 %s で実際の操作に合う', async role => {
  fx.role = role
  render(<NotificationsV8 />)
  await screen.findByText('Webhook の遅れ')
  expect(screen.getByText(/未読は青い点と太字/)).toBeTruthy()
  expect(Boolean(screen.queryByText(/押すと既読になり/))).toBe(role === 'owner')
  if (role !== 'owner') expect(screen.getByText(/押すと関係する画面へ移れます/)).toBeTruthy()
})

describe('取得失敗時の役割別案内と再読み込み復旧', () => {
  test('初回取得が403のとき、オーナーには範囲確認の案内を出し、担当者には管理者への依頼を出す', async () => {
    listImpl = () => Promise.reject(new ApiError(403, 'forbidden'))
    fx.role = 'owner'
    const ownerView = render(<NotificationsV8 />)
    await screen.findByText('この画面を見る権限がありません')
    expect(screen.getByText('この操作の権限がありません。権限や対象範囲を確認してください。')).toBeTruthy()
    expect(screen.queryByText(/オーナーか管理者に頼んでください/)).toBeNull()
    ownerView.unmount()

    fx.role = 'staff'
    render(<NotificationsV8 />)
    await screen.findByText('この画面を見る権限がありません')
    expect(screen.getByText('この操作の権限がありません。オーナーか管理者に頼んでください。')).toBeTruthy()
  })

  test('初回取得が通信・500で失敗したとき、失敗表示の「もう一度読み込む」で一覧へ復旧する', async () => {
    let failOnce = true
    listImpl = async () => {
      if (failOnce) {
        failOnce = false
        throw new ApiError(500, 'server error')
      }
      listImpl = null
      return {
        success: true,
        data: {
          items,
          counts: { all: items.length, error: 2, update: 2, unread: 2 },
          unreadCount: 2,
        },
      }
    }
    render(<NotificationsV8 />)
    await screen.findByText('読み込めませんでした')
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    await screen.findByText('Webhook の遅れ')
    expect(screen.queryByText('読み込めませんでした')).toBeNull()
  })

  test('追加読み込みが失敗したとき、loadFailureNoticeForRole の役割別案内・再読み込み帯を出し、再試行で解消する', async () => {
    totalOverride = 6
    render(<NotificationsV8 />)
    await screen.findByText('Webhook の遅れ')

    // 1. オーナーで追加取得が 403 → 既存行を残したまま役割別の失敗帯（再試行ボタンなし）を出す
    listImpl = () => Promise.reject(new ApiError(403, 'forbidden'))
    fireEvent.click(screen.getByRole('button', { name: /さらに読み込む/ }))
    const forbiddenAlert = await screen.findByRole('alert')
    expect(forbiddenAlert.textContent).toContain('通知を見る権限がありません。この操作の権限がありません。権限や対象範囲を確認してください。')
    expect(within(forbiddenAlert).queryByRole('button', { name: 'もう一度読み込む' })).toBeNull()
    expect(screen.getByText('Webhook の遅れ')).toBeTruthy()

    // 2. 追加取得が 500 失敗 → 再読み込みボタン付きの失敗帯を出し、押すと一覧を再取得して帯が消える
    listImpl = () => Promise.reject(new ApiError(500, 'server error'))
    fireEvent.click(screen.getByRole('button', { name: /さらに読み込む/ }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('表示できませんでした。再読み込みしても直らない場合はエラー報告へ。'))
    const retryBtn = within(screen.getByRole('alert')).getByRole('button', { name: 'もう一度読み込む' })
    listImpl = null
    fireEvent.click(retryBtn)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText('Webhook の遅れ')).toBeTruthy()
  })
})
