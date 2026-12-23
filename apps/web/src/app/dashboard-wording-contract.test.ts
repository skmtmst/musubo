// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatWaitRough } from '../lib/format-duration'
import { STATE_TEXT } from '@/components/shared/not-connected'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))

import { OperationalAlerts, SendQuota, SupportStatus } from '@/v8/dashboard/sections'

afterEach(cleanup)

describe('ダッシュボードの文言統一と送信枠・待ち時間表示', () => {
  it('送信枠の残りを「LINE公式 残り」でlimit - usedとして表示し、待ち時間は共通の粗い単位でそろえる', () => {
    expect(formatWaitRough(65)).toBe('1時間前')
    expect(formatWaitRough(24 * 60)).toBe('24時間前')
    expect(STATE_TEXT.error).not.toContain('取得できません')

    const { container } = render(
      React.createElement(
        'div',
        null,
        React.createElement(SendQuota, {
          delivery: { quotaLimit: 200, quotaUsed: 3, sentToday: 2, sentThisMonth: 3, failedThisMonth: 0 } as never,
          metric: undefined,
          section: { status: 'ready', updatedAt: '2026-12-01T00:00:00Z' } as never,
          onRetry: vi.fn(),
          overviewFailed: false,
        }),
        React.createElement(OperationalAlerts, {
          risk: null,
          healthIssues: [],
          oldestWaitMinutes: 9110,
          twoFactor: null,
          referenceCount: null,
          failed: false,
          updatedAt: null,
        } as never),
        React.createElement(SupportStatus, {
          inbox: { unreadCount: 2, needsReplyCount: 2, oldestWaitMinutes: 9110 } as never,
          autoOnInbound: null,
        }),
      ),
    )

    const text = container.textContent ?? ''
    expect(text).toContain('LINE公式 残り')
    expect(text).toContain('197')
    expect(text).toContain('/ 200通')
    expect(text).toContain(formatWaitRough(9110))
    expect(text).not.toContain('9,110分前')
    expect(text).not.toContain('6日7時間')
    expect(text).not.toContain('優先度順')
    expect(text).not.toContain('優先度が高い順')
    expect(text).not.toContain('自分で並べた順')
    expect(text).not.toContain('取得できません')
    expect(text).not.toContain('API error:')
  })
})
