// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Webinar, WebinarAnalytics } from '@/lib/api'
import {
  STEPS,
  nextLabelOf,
  nextStepOf,
  stepStateOf,
} from '@/v8/webinar-edit/helpers'
import { summaryRows } from '@/v8/webinar-edit/review-summary'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import BasicPane from '@/v8/webinar-edit/basic'
import ReviewPane from '@/v8/webinar-edit/review'
import { webinarEditContext, webinarWizardChrome } from '@/test-utils/webinar-edit'
import type { WebinarEditor } from '@/lib/api'
const NOT_AVAILABLE = '—'
const api = vi.hoisted(() => ({ validation: vi.fn(), publish: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), webinarApi: { publishValidation: api.validation, publish: api.publish, notifications: async () => ({ data: { settings: null } }), listFolders: async () => ({ data: [] }) } }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'visual-qa-account', accounts: [{ id: 'visual-qa-account', name: '公式アカウント' }], loading: false }) }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
const roots: Root[] = []
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { act(() => { for (const root of roots.splice(0)) root.unmount() }); document.body.innerHTML = ''; vi.resetAllMocks() })

const webinar = (over: Partial<Webinar> = {}): Webinar => ({
  id: 'webinar-1',
  accountId: 'visual-qa-account',
  title: 'NEN活用スタートセミナー',
  slug: 'nen-start',
  status: 'active',
  videoPrefix: 'webinars/nen-start',
  durationSeconds: 2538,
  schedule: [{ type: 'daily', time: '10:00' }],
  cta: null,
  ...over,
} as Webinar)

const analytics = (reservations: number): WebinarAnalytics => ({
  summary: {
    reservations, viewers: 0, registeredAndJoined: 0, watched5m: 0, watched15m: 0,
    completed: 0, avgWatchedSeconds: 0, ctaClicks: 0, formSubmissions: 0,
  },
  daily: [],
  participants: [],
} as unknown as WebinarAnalytics)

describe('段の並び', () => {
  it('設計と同じ5段', () => {
    expect(STEPS.map((s) => s.title)).toEqual(['基本設定', '動画', '案内ボタン・フォーム', '通知', '確認'])
  })

  it('次へは行き先の名前で言う', () => {
    expect(nextLabelOf('video')).toBe('案内ボタン・フォームへ')
    expect(nextStepOf('review')).toBeNull()
    expect(nextLabelOf('review')).toBeNull()
  })
})

describe('段の印', () => {
  it('通り過ぎただけでは済みにしない', () => {
    // 空のまま公開へ進めてしまう。
    expect(stepStateOf('basic', 'video', webinar({ title: '  ' }))).toBe('todo')
    expect(stepStateOf('video', 'cta', webinar({ videoPrefix: null }))).toBe('todo')
    expect(stepStateOf('video', 'cta', webinar({ schedule: [] }))).toBe('todo')
  })

  it('入力が入っていれば済み', () => {
    expect(stepStateOf('basic', 'video', webinar())).toBe('done')
    expect(stepStateOf('video', 'cta', webinar())).toBe('done')
  })

  it('分からないものを済みにしない', () => {
    // 通知の設定は別の口にあり、確認は人が読んで決めること。
    expect(stepStateOf('notifications', 'basic', webinar())).toBe('todo')
    expect(stepStateOf('review', 'basic', webinar())).toBe('todo')
  })

  it('いまの段はいまの段として出す', () => {
    expect(stepStateOf('cta', 'cta', webinar())).toBe('current')
    expect(stepStateOf('basic', 'basic', null)).toBe('current')
  })

  it('CTAの印はカード件数で決める', () => {
    /*
      N-114: 旧 webinar.cta は管理画面から書けない。カードを保存しても
      旧欄を見ると永遠に「todo」のままになるので、件数を渡して判断する。
    */
    expect(stepStateOf('cta', 'basic', webinar(), 2)).toBe('done')
    expect(stepStateOf('cta', 'basic', webinar(), 0)).toBe('todo')
    // 件数を渡さない古い呼び方だけ旧欄へ倒す（旧データの目印として残す）
    expect(stepStateOf('cta', 'basic', webinar({ cta: { label: 'x' } } as Partial<Webinar>))).toBe('done')
    expect(stepStateOf('cta', 'basic', webinar())).toBe('todo')
  })
})

describe('設定サマリー', () => {
  it('未取得は — で、0人とは分ける', () => {
    /*
      設計は「申込 184人」を出しているが、その数は1本ぶんの集計から来る。
      まだ読めていないときに0人と書くと、誰も申し込んでいないように読める。
    */
    const rows = summaryRows(webinar(), null)
    expect(rows.find((r) => r.label === '申込')?.value).toBe(NOT_AVAILABLE)
    expect(summaryRows(webinar(), analytics(0)).find((r) => r.label === '申込')?.value).toBe('0人')
    expect(summaryRows(webinar(), analytics(184)).find((r) => r.label === '申込')?.value).toBe('184人')
  })

  it('足りないものには理由を添える', () => {
    const rows = summaryRows(webinar({ videoPrefix: null, schedule: [] }), analytics(0))
    expect(rows.find((r) => r.label === '動画')?.note).toContain('視聴できません')
    expect(rows.find((r) => r.label === '配信枠')?.note).toContain('次の回')
  })

  it('内部の値をそのまま出さない', () => {
    for (const status of ['active', 'draft', 'archived'] as const) {
      const value = summaryRows(webinar({ status }), null).find((r) => r.label === '公開')?.value
      expect(value).not.toMatch(/[a-z]/)
    }
  })
})

describe('公開の可否', () => {
  it('足りないものを1つずつ言う', async () => {
    api.validation.mockResolvedValue({ data: { version: 2, blockers: ['動画が設定されていません', '配信枠が1件もありません'], warnings: [], checks: [{ key: 'video', label: '動画', status: 'failed' }, { key: 'schedule', label: '配信枠', status: 'failed' }] } })
    const host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host); roots.push(root)
    await act(async () => root.render(<ReviewPane ctx={webinarEditContext(webinar({ videoPrefix: null, schedule: [] }), { version: 2 } as WebinarEditor)} chromeFor={primary => ({ ...webinarWizardChrome, footerActions: primary })} />))
    const publish = [...host.querySelectorAll('button')].find(button => button.textContent === 'この版を公開')!
    expect(publish.disabled).toBe(false)
    await act(async () => publish.click())
    expect(host.textContent).toContain('まだ公開できません。動画がまだです。')
    expect(host.textContent).not.toContain('配信枠がまだです。')
    expect(api.publish).not.toHaveBeenCalled()
  })
})

describe('撮影の目印', () => {
  it('基本設定と確認の段が設計Nodeを描画し、不要な data-qa-open を付けない', async () => {
    api.validation.mockResolvedValue({ data: { version: 2, blockers: [], warnings: [], checks: [] } })
    const host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host); roots.push(root)
    await act(async () => root.render(<BasicPane ctx={webinarEditContext(webinar(), { version: 2, deliveryKind: 'recorded', viewingCondition: { kind: 'all', label: '申込者向け', tagId: null, tagName: null } } as WebinarEditor)} chrome={webinarWizardChrome} onDirtyChange={() => {}} registerSave={() => () => {}} />))
    expect(host.querySelector('[data-design-node="j7PP04"]')).not.toBeNull()
    expect(host.querySelector('[data-qa-open]')).toBeNull()

    await act(async () => root.render(<ReviewPane ctx={webinarEditContext(webinar(), { version: 2 } as WebinarEditor)} chromeFor={primary => ({ ...webinarWizardChrome, footerActions: primary })} />))
    expect(host.querySelector('[data-design-node="XCUNf"]')).not.toBeNull()
    expect(host.querySelector('[data-qa-open]')).toBeNull()
  })

  it('目印は重ならない', () => {
    expect(new Set(STEPS.map((s) => s.key)).size).toBe(STEPS.length)
  })
})
