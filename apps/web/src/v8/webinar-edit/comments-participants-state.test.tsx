// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  comments: vi.fn(),
  participants: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a> }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    webinarApi: {
      ...actual.webinarApi,
      comments: apiMocks.comments,
      participants: apiMocks.participants,
    },
  }
})

import { ApiError, type Webinar, type WebinarEditor } from '@/lib/api'
import { webinarDetailChrome, webinarEditContext } from '@/test-utils/webinar-edit'
import CommentsPane from './comments'
import ParticipantsPane from './participants'

beforeEach(() => {
  vi.clearAllMocks()
  document.documentElement.dataset.theme = 'v8'
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('ウェビナーの読み込み共通表示と429案内', () => {
  it('コメント演出は読み込み中に共通の読み込み表示を出す', () => {
    apiMocks.comments.mockReturnValueOnce(new Promise(() => {}))
    const { container } = render(
      <CommentsPane
        ctx={webinarEditContext({ id: 'webinar-1' } as Webinar, {} as WebinarEditor)}
        chrome={webinarDetailChrome}
        onDirtyChange={() => {}}
        registerSave={() => {}}
      />,
    )
    expect(container.querySelector('[data-list-state="loading"]')).not.toBeNull()
    expect(screen.getByLabelText('コメントを読み込んでいます')).toBeTruthy()
  })

  it('参加者一覧は429で待ち時間の案内を表示する', async () => {
    apiMocks.participants.mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 35))
    render(
      <ParticipantsPane
        ctx={webinarEditContext({ id: 'webinar-1', title: 'ウェビナー', durationSeconds: 900 } as Webinar, { version: 2 } as WebinarEditor, { analytics: null, analyticsState: 'ready' })}
        chrome={webinarDetailChrome}
      />,
    )
    expect(await screen.findByText(/35秒ほど待ってから/)).toBeTruthy()
  })
})
