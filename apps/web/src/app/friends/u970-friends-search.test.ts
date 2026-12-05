// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FRIENDS_MERGED_TABS } from '@/v8/friends/friends-tabs'

const fx = vi.hoisted(() => ({
  push: vi.fn(),
  onExport: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: fx.push, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/friends',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))

import { FriendsDataMenuV8 } from './friends-nav'

beforeEach(() => {
  fx.push.mockReset()
  fx.onExport.mockReset()
})

afterEach(cleanup)

describe('友だちデータ管理メニューと主タブ定義', () => {
  it('主タブ正本に重複検出・統合ユーザー・UID移行を1本ずつ持つ', () => {
    expect(FRIENDS_MERGED_TABS.find((t) => t.key === 'duplicates')).toMatchObject({ label: '重複検出' })
    expect(FRIENDS_MERGED_TABS.find((t) => t.key === 'merged')).toMatchObject({ label: '統合ユーザー' })
    expect(FRIENDS_MERGED_TABS.filter((t) => t.key === 'uid-migration')).toEqual([
      { key: 'uid-migration', label: 'UID移行', href: '/accounts?tab=migration' },
    ])
  })

  it('データ管理メニューに重複検出・統合ユーザー・UID移行・CSV書き出しをまとめ、重複配置しない', async () => {
    render(React.createElement(FriendsDataMenuV8, { onExportCurrentPage: fx.onExport }))
    const trigger = screen.getByRole('button', { name: /表示中をCSVで書き出す/ })
    fireEvent.click(trigger)

    expect(await screen.findByRole('menuitem', { name: '表示中をCSVで書き出す' })).toBeTruthy()
    expect(screen.getAllByText('UID移行')).toHaveLength(1)
    expect(screen.getByText('重複検出')).toBeTruthy()
    expect(screen.getByText('統合ユーザー')).toBeTruthy()
  })
})
