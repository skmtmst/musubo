// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/contents',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-1', selectedAccount: { id: 'account-1', name: '本店' }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))

let api: typeof import('@/lib/api').api
let MediaLibraryPage: typeof import('./page').default

beforeAll(async () => {
  process.env.NEXT_PUBLIC_API_URL = 'https://worker.example.com'
  ;({ api } = await import('@/lib/api'))
  ;({ default: MediaLibraryPage } = await import('./page'))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('登録メディアの認証付きダウンロードと表示URL', () => {
  it('対象メディアと選択中アカウントを指定して認証付きの口を叩く', async () => {
    const fetchSpy = vi.fn(async () => new Response('PNGDATA', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)

    const blob = await api.media.download('md/1', 'account/1')

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      'https://worker.example.com/api/media/md%2F1/download?accountId=account%2F1',
    ])
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ credentials: 'include' })
    expect(await blob.text()).toBe('PNGDATA')
  })

  it('権限なしは保存せず呼び出し側へ返す', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: false, error: 'Not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    )
    vi.stubGlobal('fetch', fetchSpy)

    await expect(api.media.download('md-1', 'account-2')).rejects.toThrow()
  })

  it('表示用URLは認証付きの口を指す', () => {
    expect(api.media.contentUrl('md/1', 'account/1')).toBe(
      'https://worker.example.com/api/media/md%2F1/content?accountId=account%2F1',
    )
  })

  it('実描画したメディア一覧は生の保存URLを直接出さず認証付きcontent URLで画像を表示する', async () => {
    verifiedStaffRole('owner')
    const rawStorageUrl = 'https://raw-public-bucket.example/secret-banner.png'
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/api/staff/me')) return json({ success: true, data: { id: 'staff-1', role: 'owner', readOnly: false } })
      if (url.includes('/api/media/quota')) {
        return json({ success: true, data: { usageBytes: 1024, reservedBytes: 0, limitBytes: 1000000, remainingBytes: 998976, usageRate: 0.01, state: 'normal' } })
      }
      if (url.includes('/api/folders')) return json({ success: true, data: [], unfiledCount: 1 })
      if (url.includes('/api/media')) {
        return json({
          success: true,
          data: {
            items: [{
              id: 'md-99',
              lineAccountId: 'account-1',
              filename: 'secret-banner.png',
              kind: 'image',
              mimeType: 'image/png',
              sizeBytes: 1024,
              width: 800,
              height: 600,
              durationMs: null,
              url: rawStorageUrl,
              folderId: null,
              createdAt: '2026-12-01T00:00:00Z',
              updatedAt: '2026-12-01T00:00:00Z',
              usageCount: 0,
              archivedAt: null,
              archiveReason: null,
            }],
            total: 1,
            limit: 20,
            offset: 0,
          },
        })
      }
      return json({ success: true, data: [] })
    }))

    const { container } = render(React.createElement(MediaLibraryPage))
    await screen.findByText('secret-banner.png')
    expect(container.innerHTML).not.toContain(rawStorageUrl)
    const imgs = Array.from(container.querySelectorAll('img'))
    expect(imgs.length).toBeGreaterThan(0)
    expect(imgs.some((img) => img.getAttribute('src')?.includes('/api/media/md-99/content'))).toBe(true)
  })
})
