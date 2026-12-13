// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import type { GooglePost, GooglePostListData } from '@/lib/restaurant-google-api'
import { PostsBoard } from './posts'

const fixture = vi.hoisted(() => ({
  posts: vi.fn(),
  syncPosts: vi.fn(),
  retryInstagram: vi.fn(),
  unschedulePost: vi.fn(),
}))

vi.mock('@/lib/restaurant-google-api', async (original) => ({
  ...await original<typeof import('@/lib/restaurant-google-api')>(),
  restaurantGoogleApi: {
    posts: fixture.posts,
    syncPosts: fixture.syncPosts,
    retryInstagram: fixture.retryInstagram,
    unschedulePost: fixture.unschedulePost,
  },
}))

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: () => new Promise(() => {}) },
    },
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/restaurant-test/google',
  useSearchParams: () => new URLSearchParams(),
}))

function buildPost(id: string, patch: Partial<GooglePost>): GooglePost {
  return {
    id,
    kind: 'standard',
    origin: 'admin',
    summary: `${id}の本文`,
    title: null,
    schedule: null,
    cta: null,
    offer: null,
    media: [],
    instagram: null,
    publishMode: 'now',
    publishAt: null,
    status: 'published',
    googleState: 'LIVE',
    searchUrl: null,
    staffName: null,
    error: null,
    createdAt: '2026-10-01T02:00:00.000Z',
    sentAt: '2026-10-01T02:00:00.000Z',
    publishedAt: '2026-10-01T02:00:00.000Z',
    updatedAt: '2026-10-01T02:00:00.000Z',
    confirmationRevision: 1,
    ...patch,
  }
}

function buildList(posts: GooglePost[]): GooglePostListData {
  return {
    success: true,
    posts,
    page: 1,
    perPage: 20,
    total: posts.length,
    counts: { all: posts.length, draft: 0, published: 1, attention: 0, scheduled: 1 },
    writeEnabled: true,
    permissions: { canPublish: true },
  }
}

describe('Google投稿一覧の共通表と状態札', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    verifiedStaffRole('owner')
    fixture.syncPosts.mockResolvedValue({ success: true })
    fixture.retryInstagram.mockResolvedValue({ success: true })
    fixture.unschedulePost.mockResolvedValue({ success: true })
  })

  afterEach(() => {
    cleanup()
    forgetStaffIdentity()
  })

  it('共通の表に見出し列を並べ、投稿と同時投稿の状態を共通の状態札で表示しつつ行操作を保つ', async () => {
    const go = vi.fn()
    fixture.posts.mockResolvedValue(buildList([
      buildPost('p-pub', {
        kind: 'offer',
        origin: 'google',
        title: '秋の鹿肉コース',
        status: 'published',
        publishedAt: '2026-10-01T02:00:00.000Z',
        instagram: {
          enabled: true,
          caption: null,
          mediaId: 'm-1',
          status: 'failed',
          permalink: null,
          error: '画像を読めませんでした',
        },
      }),
      buildPost('p-sched', {
        kind: 'event',
        title: 'ジビエの夕べ',
        status: 'scheduled',
        publishMode: 'scheduled',
        publishAt: '2026-12-12T02:00:00.000Z',
        publishedAt: null,
      }),
    ]))

    render(<PostsBoard accountId="acc-1" go={go} />)

    const table = await screen.findByRole('table', { name: '投稿一覧' })
    expect(table.closest('[data-design-part="card"]')).toBeNull()

    const headers = within(table).getAllByRole('columnheader').map((cell) => cell.textContent?.trim())
    expect(headers).toEqual(['種類', '内容', '日時', '状態', '操作'])

    const bodyRows = Array.from(table.querySelectorAll('tbody tr'))
    expect(bodyRows).toHaveLength(2)

    expect(within(bodyRows[0] as HTMLElement).getByText('Googleで作成')).toBeTruthy()
    const pubBadge = within(bodyRows[0] as HTMLElement).getByText('公開済み').closest('[data-design-node="xRvDB"]')
    expect(pubBadge?.getAttribute('data-tone')).toBe('success')
    const igBadge = within(bodyRows[0] as HTMLElement).getByText('Instagram 失敗・もう一度送る').closest('[data-design-node="xRvDB"]')
    expect(igBadge?.getAttribute('data-tone')).toBe('danger')
    expect(igBadge?.getAttribute('title')).toBe('画像を読めませんでした')

    const schedBadge = within(bodyRows[1] as HTMLElement).getByText('予約中').closest('[data-design-node="xRvDB"]')
    expect(schedBadge?.getAttribute('data-tone')).toBe('info')

    fireEvent.click(within(bodyRows[0] as HTMLElement).getByRole('button', { name: '投稿「秋の鹿肉コース」の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Instagram へ再送' }))
    await waitFor(() => expect(fixture.retryInstagram).toHaveBeenCalledWith('acc-1', 'p-pub'))

    fireEvent.click(screen.getByRole('button', { name: '投稿を作る' }))
    expect(go).toHaveBeenCalledWith({ tab: 'posts', view: 'new', kind: 'standard' })
  })
})
