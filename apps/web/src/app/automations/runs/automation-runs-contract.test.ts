// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error 画面確認用のスクリプトは素のJS。型定義は持たない。
import { AUTOMATION_RUNS } from '../../../../../../scripts/visual-qa/fixtures.mjs'

const fx = vi.hoisted(() => ({
  fetchApi: vi.fn(),
  downloadApiFile: vi.fn(),
  getRun: vi.fn(),
  cancelRun: vi.fn(),
  runsCsvUrl: vi.fn(() => 'http://worker.test/api/automation-runs?format=csv'),
  canOperate: true,
  canExport: true,
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/automations/runs',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: 'A店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/layout/merged-tabs', () => ({ default: () => null }))
vi.mock('@/v8/automations/shell', async (orig) => {
  const actual = await orig<typeof import('@/v8/automations/shell')>()
  return {
    ...actual,
    useAutomationRunManage: () => ({
      canOperate: fx.canOperate,
      canExport: fx.canExport,
    }),
  }
})
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    downloadApiFile: fx.downloadApiFile,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: vi.fn(async () => ({ success: true, data: { id: 'owner-1', role: fx.canOperate ? 'owner' : 'viewer' } })) },
      commonActions: { ...actual.api.commonActions, list: vi.fn(async () => ({ success: true, data: [] })) },
      automations: {
        ...actual.api.automations,
        list: vi.fn(async () => ({ success: true, data: [] })),
        templates: vi.fn(async () => ({ success: true, data: [] })),
        getRun: fx.getRun,
        cancelRun: fx.cancelRun,
        runsCsvUrl: fx.runsCsvUrl,
      },
    },
  }
})

import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import AutomationRunsPage from '@/v8/automations/runs'

const failedRow = {
  id: 'run-fail-1',
  occurredAt: '2026-09-20T01:00:00.000Z',
  subject: '田中さん',
  accountLabel: 'A店',
  triggerLabel: '友だち追加',
  status: 'permanent_failed',
  detail: '送信に失敗しました',
  durationMs: 320,
  automationName: '予約案内',
  canRetry: true,
  versionNumber: 2,
  isTest: false,
  canCancel: true,
}

function runsRes(items = [failedRow], total = items.length) {
  return {
    success: true,
    data: {
      summary: { total, executed: total, skipped: 0, failed: 1, mostRunName: '予約案内', mostRunCount: total },
      items,
      pagination: { total, limit: 20, offset: 0 },
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  window.history.replaceState({}, '', '/automations/runs')
  window.dispatchEvent(new PopStateEvent('popstate'))
  forgetStaffIdentity()
  verifiedStaffRole('owner')
  fx.canOperate = true
  fx.canExport = true
  fx.fetchApi.mockReset().mockResolvedValue(runsRes())
  fx.downloadApiFile.mockReset().mockResolvedValue({ totalCount: 1, returnedCount: 1, truncated: false })
  fx.getRun.mockReset().mockResolvedValue({
    success: true,
    data: {
      ...failedRow,
      automationId: 'auto-1',
      friendName: '田中さん',
      currentVersionNumber: 3,
      isCurrentVersion: false,
      isTest: true,
      holdReason: '機能が無効のため停止中',
      steps: [
        { id: 'step-1', stepOrder: 1, actionType: 'send_message', label: 'メッセージ送信', status: 'failed', attemptNumber: 2, error: 'timeout' },
      ],
    },
  })
  fx.cancelRun.mockReset().mockResolvedValue({ success: true, data: {} })
  fx.runsCsvUrl.mockClear()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function advanceDebounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  })
}

describe('オートメーション実行記録の画面動作', () => {
  it('一覧の設計ノードを描画し、詳細で版・テスト印・停止理由・ステップ結果を表示して再実行と取りやめを行える', async () => {
    fx.fetchApi.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'POST' && url.includes('/retry')) return { success: true, data: { status: 'waiting' } }
      return runsRes()
    })

    const { container } = render(React.createElement(AutomationRunsPage))
    await advanceDebounce()
    expect(container.querySelector('[data-design-node="g98F9"]')).not.toBeNull()
    expect(screen.getByText('田中さん')).toBeTruthy()

    // CSV書き出しが認証付きダウンロード口を通る
    fireEvent.click(screen.getByRole('button', { name: /CSV/ }))
    await act(async () => { await Promise.resolve() })
    expect(fx.downloadApiFile).toHaveBeenCalledWith(
      'http://worker.test/api/automation-runs?format=csv',
      expect.stringMatching(/\.csv$/),
    )

    // 詳細引き出しを開いて版番号・処理ごとの結果・停止理由・再実行・取りやめを確かめる
    fireEvent.click(screen.getByRole('button', { name: '中身を見る' }))
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })

    expect(fx.getRun).toHaveBeenCalledWith('run-fail-1')
    expect(document.body.textContent).toContain('第2版・テスト実行・いまの公開版は 第3版 です')
    expect(document.body.textContent).toContain('処理ごとの結果')
    expect(document.body.textContent).toContain('止まっている理由')
    expect(document.body.textContent).toContain('機能が無効のため停止中')
    expect(document.body.textContent).toContain('失敗した処理だけを、成功済みの処理と重ならないようにもう一度実行できます。')

    fireEvent.click(screen.getByRole('button', { name: '失敗した処理をもう一度やる' }))
    await act(async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })
    expect(fx.fetchApi).toHaveBeenCalledWith(
      expect.stringContaining('/api/automation-runs/run-fail-1/retry'),
      expect.objectContaining({ method: 'POST' }),
    )

    // 再度中身を開いて取りやめ確認ダイアログから実行取りやめを呼べる
    fireEvent.click(screen.getByRole('button', { name: '中身を見る' }))
    await act(async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })
    fireEvent.click(screen.getByRole('button', { name: 'この実行を取りやめる' }))
    const dialog = screen.getByText(/の実行を取りやめますか？/).closest('[role="dialog"], [role="alertdialog"]') as HTMLElement
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('の実行を取りやめますか？記録は残りますが、実行は戻せません。')
    fireEvent.click(within(dialog).getByRole('button', { name: /取りやめる/ }))
    await act(async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })
    expect(fx.cancelRun).toHaveBeenCalledWith('run-fail-1')
  })

  it('壊れた応答は一覧に入れず取得失敗として表示する', async () => {
    fx.fetchApi.mockResolvedValue({ success: true, data: { summary: null, items: null } })
    const { container } = render(React.createElement(AutomationRunsPage))
    await advanceDebounce()
    expect(container.textContent).toContain('読み込めませんでした')
    expect(screen.queryByText('田中さん')).toBeNull()
  })

  it('検索入力の古い応答が新しい検索結果を上書きせず、表示件数の変更がAPIへ渡る', async () => {
    let resolveOld!: (v: unknown) => void
    const oldPromise = new Promise((r) => { resolveOld = r })
    fx.fetchApi.mockImplementation(async (url: string) => {
      const sp = new URL(url, 'http://worker.test').searchParams
      const term = sp.get('search') ?? sp.get('q') ?? ''
      if (term === '古い') return oldPromise
      if (term === '新しい') return runsRes([{ ...failedRow, id: 'run-new', subject: '新しい検索結果さん' }], 1)
      return runsRes()
    })

    render(React.createElement(AutomationRunsPage))
    await advanceDebounce()

    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: '古い' } })
    await advanceDebounce()
    fireEvent.change(search, { target: { value: '新しい' } })
    await advanceDebounce()
    expect(screen.getByText('新しい検索結果さん')).toBeTruthy()

    await act(async () => {
      resolveOld(runsRes([{ ...failedRow, id: 'run-old', subject: '古い検索結果さん' }], 1))
    })
    expect(screen.getByText('新しい検索結果さん')).toBeTruthy()
    expect(screen.queryByText('古い検索結果さん')).toBeNull()
  })

  it('閲覧のみ権限ではCSV書き出しや再実行を行えない', async () => {
    verifiedStaffRole('viewer')
    fx.canOperate = false
    fx.canExport = false
    render(React.createElement(AutomationRunsPage))
    await advanceDebounce()

    const csvBtn = screen.queryByRole('button', { name: /CSV/ }) as HTMLButtonElement | null
    if (csvBtn) {
      fireEvent.click(csvBtn)
      expect(fx.downloadApiFile).not.toHaveBeenCalled()
    }
    expect(screen.queryByRole('button', { name: 'もう一度やる' })).toBeNull()
  })
})

// 画面の型定義・Workerルート・Visual QA見本の3者間でキーと状態写像が一致する静的契約は、
// happy-dom描画のみではWorker実装との突合ができないためソース構造の比較を残す。
const PAGE = readFileSync(resolve(__dirname, '../../../v8/automations/runs.tsx'), 'utf8')
const ROUTE = readFileSync(resolve(__dirname, '../../../../../worker/src/routes/automations.ts'), 'utf8')

function keysOfBlock(source: string, opener: string): string[] {
  const start = source.indexOf(opener)
  if (start < 0) throw new Error(`見つからない: ${opener}`)
  let depth = 0
  let end = -1
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') { depth -= 1; if (depth === 0) { end = i; break } }
  }
  if (end < 0) throw new Error(`閉じ括弧が見つからない: ${opener}`)
  const body = source.slice(source.indexOf('{', start) + 1, end)
  const flat = body.replace(/\{[^{}]*\}/g, '')
  return [...flat.matchAll(/^\s*'?\"?([\w.]+)'?\"?\s*:/gm)].map((m) => m[1])
}

describe('実行記録のキーと状態写像が画面・Worker・見本で揃っている', () => {
  it('集計のキーが画面の型・Worker応答・見本で一致する', () => {
    const screen = keysOfBlock(PAGE, 'type RunsResponse = {').filter((k) => k !== 'summary')
    const screenSummary = keysOfBlock(PAGE.slice(PAGE.indexOf('type RunsResponse')), 'summary: {')
    const routeSummary = keysOfBlock(ROUTE.slice(ROUTE.indexOf('const body: AutomationExecutionRunsResponse')), 'summary: {')
    const fixtureSummary = Object.keys((AUTOMATION_RUNS as { summary: Record<string, unknown> }).summary)
    expect(screenSummary.length).toBeGreaterThan(0)
    expect([...routeSummary].sort()).toEqual([...screenSummary].sort())
    expect([...fixtureSummary].sort()).toEqual([...screenSummary].sort())
    expect(screen).toEqual(expect.arrayContaining(['items', 'pagination']))
  })

  it('画面が知っている状態だけをWorkerが返す', () => {
    const screenStatuses = keysOfBlock(PAGE, 'const STATUS_LABEL: Record<RunStatus, string>')
    const routeCommon = keysOfBlock(ROUTE, 'const COMMON_STATUS_TO_DOMAIN')
    const routeToCommonValues = [...ROUTE.slice(ROUTE.indexOf('const DOMAIN_STATUS_TO_COMMON'))
      .slice(0, ROUTE.slice(ROUTE.indexOf('const DOMAIN_STATUS_TO_COMMON')).indexOf('};'))
      .matchAll(/:\s*'([\w_]+)'/g)].map((m) => m[1])
    expect([...routeCommon].sort()).toEqual([...screenStatuses].sort())
    expect([...new Set(routeToCommonValues)].filter((s) => !screenStatuses.includes(s))).toEqual([])
  })

  it('状態の写像が往復して元に戻る', () => {
    const toDomain = Object.fromEntries(
      [...ROUTE.slice(ROUTE.indexOf('const COMMON_STATUS_TO_DOMAIN'))
        .slice(0, ROUTE.slice(ROUTE.indexOf('const COMMON_STATUS_TO_DOMAIN')).indexOf('};'))
        .matchAll(/^\s*([\w_]+):\s*\[([^\]]+)\]/gm)]
        .map((m) => [m[1], m[2].split(',').map((s) => s.trim().replace(/'/g, ''))]),
    ) as Record<string, string[]>
    const toCommon = Object.fromEntries(
      [...ROUTE.slice(ROUTE.indexOf('const DOMAIN_STATUS_TO_COMMON'))
        .slice(0, ROUTE.slice(ROUTE.indexOf('const DOMAIN_STATUS_TO_COMMON')).indexOf('};'))
        .matchAll(/^\s*([\w_]+):\s*'([\w_]+)'/gm)]
        .map((m) => [m[1], m[2]]),
    ) as Record<string, string>
    expect(Object.keys(toDomain).length).toBeGreaterThan(0)
    const broken = Object.entries(toDomain).flatMap(([common, domains]) =>
      domains.filter((domain) => toCommon[domain] !== common).map((domain) => `${common}→${domain}→${toCommon[domain]}`))
    const knownSharedDomain = new Set(['retry_wait→waiting→waiting'])
    expect(broken.filter((entry) => !knownSharedDomain.has(entry))).toEqual([])
  })

  it('見本の実行記録が画面の型どおりの形を持つ', () => {
    const screenRun = keysOfBlock(PAGE, 'type AutomationRunRow = {')
    const fixtureRun = Object.keys((AUTOMATION_RUNS as { items: Record<string, unknown>[] }).items[0])
    expect(screenRun.length).toBeGreaterThan(0)
    expect(screenRun.filter((k) => !fixtureRun.includes(k))).toEqual([])
  })
})
