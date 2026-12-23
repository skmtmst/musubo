// @vitest-environment happy-dom
import React, { act } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/reminders/edit',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccount: { id: 'account-1', name: '公式A' }, selectedAccountId: 'account-1', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())

import ReminderEditV8 from '@/v8/reminders/edit'

// コンテナクエリ・CSS変数・flex-wrap規則はDOM単体描画で計測できないためCSS定義の文字確認を残す。
const CSS = readFileSync(join(process.cwd(), 'src/v8/reminders/edit.module.css'), 'utf8')
const FRAME = readFileSync(join(process.cwd(), 'src/components/templates/page-templates.module.css'), 'utf8')
const TOKENS = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8')

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('1351'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  })
  vi.stubGlobal('fetch', async (input: unknown) => {
    const raw = typeof input === 'string' ? input : String(input)
    const path = raw.startsWith('http') ? raw.slice(new URL(raw).origin.length) : raw
    const data = path.includes('/draft')
      ? {
          reminderId: 'r-1',
          settings: {
            name: '予約前日のご案内',
            description: null,
            folderId: null,
            triggerType: 'booking',
            triggerFieldId: null,
            triggerEventId: null,
            repeatYearly: false,
            leapYearPolicy: 'feb28',
            deliveryMode: 'all',
            steps: [{ stableStepId: 'step-1', offsetMinutes: 0, offsetDays: 1, sendAtTime: '18:00', messageType: 'text', messageContent: 'こんにちは' }],
          },
        }
      : []
    return new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('通知ステップ編集の中幅レイアウト', () => {
  it('狭い板では右のスマホプレビューを畳み、開く操作で詳細パネルを表示する', async () => {
    render(React.createElement(ReminderEditV8, { reminderId: 'r-1', stage: 'messages' }))
    await waitFor(() => expect(document.body.textContent).toContain('通知の中身'))
    const previewTrigger = screen.getByRole('button', { name: /LINEでの見え方を見る/ })
    await act(async () => { fireEvent.click(previewTrigger) })
    expect(await screen.findByRole('dialog', { name: 'LINEでの見え方' })).toBeTruthy()
    expect(FRAME).toContain('@container v8-page (max-width: 1099px)')
    expect(FRAME).toContain('.preview { width: var(--tpl-preview-narrow-width);')
  })

  it('送信時刻の欄は採用済みの幅を使い、行を安全に折り返す', () => {
    expect(CSS).toContain('.timingTime { width: var(--tpl-rm-time-w); }')
    expect(TOKENS).toContain('--tpl-rm-time-w: 140px')
    expect(CSS).toContain('.timingRow { display: flex; flex-wrap: wrap;')
  })
})
