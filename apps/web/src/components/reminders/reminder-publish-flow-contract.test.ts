// @vitest-environment happy-dom
import { readUiSource } from '../../../scripts/test-ui-source.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readImplementationSource } from '../../../../worker/src/test-utils/implementation-source'
import { api } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { reminderStopSummary } from '@/components/reminders/reminder-labels'

const ROOT = process.cwd()
const FLOW = readUiSource(join(ROOT, 'src/v8/reminders/edit.tsx'), 'utf8')
const NEW_PAGE = readFileSync(join(ROOT, 'src/v8/reminders/new/new.tsx'), 'utf8')
const DETAIL_PAGE = readFileSync(join(ROOT, 'src/v8/reminders/detail.tsx'), 'utf8')
const WORKER_ROUTE = readImplementationSource(join(ROOT, '../worker/src/routes/reminders.ts'))

afterEach(() => {
  clearApiReadCache()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('リマインダ公開フローのAPI経路と禁止パターン監視', () => {
  it('下書き取得・配信予定・テスト送信・検証・公開はすべて対象ID配下のAPIへ送る', async () => {
    const called: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      called.push(`${init?.method ?? 'GET'} ${String(input)}`)
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    await api.reminders.getDraft('rem-42')
    await api.reminders.previewDraft('rem-42')
    await api.reminders.testDraft('rem-42', 'idem-1')
    await api.reminders.validateDraft('rem-42')
    await api.reminders.publishDraft('rem-42')

    expect(called.some((c) => c.includes('/api/reminders/rem-42/draft'))).toBe(true)
    expect(called.some((c) => c.includes('/api/reminders/rem-42/preview'))).toBe(true)
    expect(called.some((c) => c.includes('/api/reminders/rem-42/test-send'))).toBe(true)
    expect(called.some((c) => c.includes('/api/reminders/rem-42/validate'))).toBe(true)
    expect(called.some((c) => c.includes('/api/reminders/rem-42/publish'))).toBe(true)
    expect(reminderStopSummary({ bookingCancelled: true, friendBlocked: true })).toContain('予約取消で即時停止')
  })

  it('動かないボタン・固定値・未実装Slack約束・二重実装を残さない', () => {
    for (const label of ['条件を編集', '＋ アクションを追加する', 'この通知を複製', '通知イメージを見る']) {
      expect(FLOW, `${label} が公開フローに描かれています`).not.toContain(`>${label}<`)
    }
    for (const label of ['＋ フォルダを追加する', 'ひな形を管理']) {
      expect(NEW_PAGE, `${label} が新規作成に描かれています`).not.toContain(`>${label}<`)
    }
    const FIXED = [
      '71人', '82人', '2人が重複', '1,194通',
      'テスト済み 2026/09/06 18:00', '08:00〜21:00', '翌朝に繰り越す',
      'meet.google.com', '前日・1時間前・当日', '8/24（月）', '8/26 09:00',
      'Kentaさん', '>Kenta<',
    ]
    for (const literal of FIXED) {
      expect(FLOW, `${literal} が公開フローに残っています`).not.toContain(literal)
      expect(DETAIL_PAGE, `${literal} が詳細に残っています`).not.toContain(literal)
    }
    expect(FLOW).not.toContain('Slack')
    expect(WORKER_ROUTE).not.toContain('slack')
    expect(FLOW).not.toContain("secondary={{ label: '戻って修正' }}")
    expect(FLOW).not.toContain('status="テスト済み')
    expect(DETAIL_PAGE).not.toContain('label="停止予定" value="—"')
    expect(existsSync(join(ROOT, 'src/components/reminders/reminder-step-editor-v6.tsx'))).toBe(false)
    expect(FLOW).not.toContain('LegacyReminderEditInner')
  })
})
