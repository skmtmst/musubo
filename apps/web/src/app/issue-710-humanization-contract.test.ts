// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { minutesBeforeLabel } from './booking/lib/format-time'
import { beforeLabel } from '@/v8/booking-menus/lib/rule-choices'
import { formatHoursBeforeHint, formatMinutesLengthHint } from '@/lib/format-duration'
import { formatMediaSize } from './contents/media-usage-display'
import MediaUploadDialog from '@/v8/contents/media-upload-dialog'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/contents',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      media: { ...actual.api.media, upload: vi.fn() },
    },
  }
})

afterEach(cleanup)

describe('分の期限と容量の人間化フォーマット', () => {
  it('受付締切・キャンセル期限の読み替え関数が正しい単位へ変換する', () => {
    expect(minutesBeforeLabel(1440)).toBe('24時間前')
    expect(minutesBeforeLabel(90)).toBe('1時間30分前')
    expect(minutesBeforeLabel(2880)).toBe('2日前')
    expect(minutesBeforeLabel(30)).toBeNull()
    expect(beforeLabel(1440)).toBe('24 時間前まで')
    expect(beforeLabel(30)).toBe('30 分前まで')
    expect(beforeLabel(0)).toBe('直前まで')
  })

  it('仮押さえ保持時間・当日お知らせの読み替え関数が正しい単位へ変換する', () => {
    expect(formatMinutesLengthHint(1440)).toBe('1日')
    expect(formatMinutesLengthHint(30)).toBeNull()
    expect(formatHoursBeforeHint(72)).toBe('3日前')
    expect(formatHoursBeforeHint(2)).toBeNull()
  })

  it('formatMediaSize が 1024MB 超を GB へ切り替え、登録ダイアログの選択済み一覧でも反映される', async () => {
    expect(formatMediaSize(2 * 1024 * 1024 * 1024)).toBe('2.0 GB')
    expect(formatMediaSize(3 * 1024 * 1024)).toBe('3.0 MB')

    render(
      React.createElement(MediaUploadDialog, {
        open: true,
        accountId: 'acc-1',
        folders: [],
        initialFolderId: '',
        onClose: vi.fn(),
        onComplete: vi.fn(),
      }),
    )
    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement
    const sampleFile = new File(['x'], 'banner.png', { type: 'image/png' })
    Object.defineProperty(sampleFile, 'size', { value: 3 * 1024 * 1024 })
    fireEvent.change(input, { target: { files: [sampleFile] } })
    expect(await screen.findByText(/3\.0 MB/)).toBeTruthy()
  })
})
