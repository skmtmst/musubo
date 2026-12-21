// @vitest-environment happy-dom
/*
 * 予約投稿（公開方法「日時を指定」）の表示仕様。絵は post-editor-ux.pen の ②′。
 *  - 「日時を指定」を選んだときだけ「公開する日時」の欄を出し、保存では日本時間の入力を UTC の時刻で送る。
 *  - 確認の画面は「公開予定」に日時を出し、予約したあとは［予約を取り消す］だけを出す。
 *  - 一覧は「予約中」の札と公開予定の日時。「…」から予約を取り消せる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import type { GooglePost, GooglePostListData } from '@/lib/restaurant-google-api'
import { PostConfirm, PostEditor, PostsBoard } from './posts'

const fixture = vi.hoisted(() => ({
  posts: vi.fn(),
  post: vi.fn(),
  syncPosts: vi.fn(),
  createPost: vi.fn(),
  savePost: vi.fn(),
  publishPost: vi.fn(),
  unschedulePost: vi.fn(),
  igConnection: vi.fn(),
}))

vi.mock('@/lib/restaurant-google-api', () => ({
  restaurantGoogleApi: {
    posts: fixture.posts,
    post: fixture.post,
    syncPosts: fixture.syncPosts,
    createPost: fixture.createPost,
    savePost: fixture.savePost,
    publishPost: fixture.publishPost,
    unschedulePost: fixture.unschedulePost,
  },
}))

vi.mock('@/lib/api', () => ({
  api: {
    instagram: { connection: fixture.igConnection },
    media: { list: vi.fn(), download: vi.fn(), readContent: vi.fn(), contentUrl: (id: string) => `https://example.test/media/${id}` },
  },
  ApiError: class ApiError extends Error {},
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/restaurant-test/google',
  useSearchParams: () => new URLSearchParams(),
}))

const go = vi.fn()
/** 日本時間では 12月12日の午前11時。 */
const AT = '2026-12-12T02:00:00.000Z'

function post(patch: Partial<GooglePost>): GooglePost {
  return {
    id: 'p-1', kind: 'standard', origin: 'admin', summary: '12月の営業日のお知らせです。', title: null, schedule: null, cta: null, offer: null,
    media: [], instagram: null, publishMode: 'now', publishAt: null, status: 'draft', googleState: null, searchUrl: null, staffName: null, error: null,
    createdAt: '2026-12-10T01:00:00.000Z', sentAt: null, publishedAt: null, updatedAt: '2026-12-10T01:00:00.000Z', ...patch,
  }
}
const details = (patch: Partial<GooglePost>) => ({ success: true, post: post(patch), store: { id: 'store', name: '然カフェ 本店' }, writeEnabled: true, canPublish: true })

beforeEach(() => {
  verifiedStaffRole('owner')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-10T03:00:00.000Z'))
  fixture.igConnection.mockResolvedValue({ success: true, data: { state: 'unconfigured', replyEnabled: false } })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('投稿を作る：公開方法', () => {
  it('「今すぐ」のときは日時の欄を出さず、今すぐとして送る', async () => {
    fixture.createPost.mockResolvedValue({ post: post({}) })
    render(<PostEditor accountId="acc-1" kind="standard" postId={null} go={go} />)

    fireEvent.change(await screen.findByLabelText(/本文/), { target: { value: '12月の営業日のお知らせです。' } })
    expect(screen.queryByText('公開する日時')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))

    await waitFor(() => expect(fixture.createPost).toHaveBeenCalled())
    expect(fixture.createPost.mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ publishMode: 'now', publishAt: null })]))
  })

  it('日時を指定した下書きは日時の欄を出し、日本時間の入力を UTC の時刻で送る', async () => {
    fixture.post.mockResolvedValue(details({ publishMode: 'scheduled', publishAt: AT }))
    fixture.savePost.mockResolvedValue({ post: post({ publishMode: 'scheduled', publishAt: AT }) })
    render(<PostEditor accountId="acc-1" kind="standard" postId="p-1" go={go} />)

    expect(await screen.findByText('公開する日時')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))

    await waitFor(() => expect(fixture.savePost).toHaveBeenCalled())
    expect(fixture.savePost.mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ publishMode: 'scheduled', publishAt: AT })]))
  })

  it('過ぎた日時のままでは保存せず、欄の下に理由を出す', async () => {
    fixture.post.mockResolvedValue(details({ publishMode: 'scheduled', publishAt: '2026-12-09T02:00:00.000Z' }))
    render(<PostEditor accountId="acc-1" kind="standard" postId="p-1" go={go} />)

    await screen.findByText('公開する日時')
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))

    expect(await screen.findByText('公開する日時は、今より後にしてください。')).toBeTruthy()
    expect(fixture.savePost).not.toHaveBeenCalled()
  })
})

describe('公開前の確認：予約', () => {
  it('公開予定に日時を出し、予約すると［予約を取り消す］だけになる', async () => {
    fixture.post.mockResolvedValue(details({ publishMode: 'scheduled', publishAt: AT }))
    fixture.publishPost.mockResolvedValue({ success: true, scheduled: true, post: post({ publishMode: 'scheduled', publishAt: AT, status: 'scheduled' }) })
    render(<PostConfirm accountId="acc-1" id="p-1" go={go} />)

    expect(await screen.findByText('12月12日 11:00（日本時間）')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: /確認しました/ }))
    fireEvent.click(screen.getByRole('button', { name: 'この内容で予約する' }))

    expect(await screen.findByText('予約しました。12月12日 11:00（日本時間）に公開します。')).toBeTruthy()
    expect(screen.getByText('この投稿を予約しました')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'この内容で予約する' })).toBeNull()

    fixture.unschedulePost.mockResolvedValue({ success: true, post: post({ publishMode: 'scheduled', publishAt: AT, status: 'draft' }) })
    fireEvent.click(screen.getByRole('button', { name: '予約を取り消す' }))
    await waitFor(() => expect(fixture.unschedulePost).toHaveBeenCalledWith('acc-1', 'p-1'))
    expect(await screen.findByRole('button', { name: 'この内容で予約する' })).toBeTruthy()
  })

  it('今すぐの投稿は今までどおり「今すぐ（日本時間）」', async () => {
    fixture.post.mockResolvedValue(details({}))
    render(<PostConfirm accountId="acc-1" id="p-1" go={go} />)
    expect(await screen.findByText('今すぐ（日本時間）')).toBeTruthy()
  })
})

describe('投稿一覧：予約', () => {
  const list = (posts: GooglePost[]): GooglePostListData => ({
    success: true, posts, page: 1, perPage: 20, total: posts.length,
    counts: { all: posts.length, draft: 0, published: 0, attention: 0, scheduled: posts.length }, writeEnabled: true, permissions: { canPublish: true },
  })

  it('予約中の札と公開予定の日時を出し、「…」から予約を取り消せる', async () => {
    fixture.posts.mockResolvedValue(list([post({ status: 'scheduled', publishMode: 'scheduled', publishAt: AT })]))
    fixture.unschedulePost.mockResolvedValue({ success: true })
    render(<PostsBoard accountId="acc-1" go={go} />)

    expect(await screen.findByText('予約中')).toBeTruthy()
    expect(screen.getByText('12/12 11:00 公開予定')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '投稿「12月の営業日のお知らせです。」の操作' }))
    expect(screen.queryByText('編集')).toBeNull()
    fireEvent.click(screen.getByText('予約を取り消す'))
    await waitFor(() => expect(fixture.unschedulePost).toHaveBeenCalledWith('acc-1', 'p-1'))
  })
})
