// @vitest-environment happy-dom
/*
 * A32-01: 「不明」と「断定」の混在を直す契約。
 *
 * - 実測で裏付けられない影響（外部通知の不達・友だちの減少・配信の停滞）は
 *   「可能性」として案内し、断定しない。
 * - severity=unknown（データ不足・未取得）の異常では「影響の有無も未確認」と
 *   出し、実測失敗と同じ影響文を当てない。
 * - 期限切れ(stale)の実行結果は項目の判定を「未確認」へ倒し、古い結果である
 *   ことを本文へ明示する。
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { OperationAlert, OperationHealthSnapshot } from '@/lib/api'
import { HealthPanelV8 as HealthPanel, OpenAlerts as OperationAlertsPanel } from '@/v8/settings/emergency/health'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const healthResponse = vi.hoisted(() => ({
  handler: null as ((accountId: string) => Promise<unknown>) | null,
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      operations: {
        ...actual.api.operations,
        health: (accountId: string) => (
          healthResponse.handler?.(accountId) ?? Promise.resolve({ success: false as const, error: 'no handler' })
        ) as Promise<never>,
        preview: () => Promise.resolve({ success: false as const, error: 'not prepared' }),
        alerts: () => Promise.resolve({ success: true as const, data: [] }),
      },
    },
  }
})


function alert(overrides: Partial<OperationAlert> = {}): OperationAlert {
  return {
    id: 'alert-1',
    lineAccountId: 'account-1',
    checkKey: 'webhook',
    status: 'open',
    severity: 'warning',
    summary: 'Webhook受信に失敗があります',
    sourceRunId: 'run-1',
    firstDetectedAt: '2026-09-16T00:00:00.000Z',
    lastDetectedAt: '2026-09-16T00:00:00.000Z',
    acknowledgedAt: null,
    acknowledgedById: null,
    acknowledgementNote: null,
    resolvedAt: null,
    version: 1,
    reopenedCount: 0,
    createdAt: '2026-09-16T00:00:00.000Z',
    updatedAt: '2026-09-16T00:00:00.000Z',
    notification: { queued: 0, sending: 0, sent: 0, failed: 0, unconfigured: 0, total: 0 },
    events: [{
      id: 'event-1', action: 'opened', severity: 'warning', summary: 'Webhook受信に失敗があります',
      actorId: null, note: null, alertVersion: 1, createdAt: '2026-09-16T00:00:00.000Z',
    }],
    ...overrides,
  }
}

function staleSnapshot(): { success: true; data: OperationHealthSnapshot } {
  return {
    success: true,
    data: {
      latestRun: {
        id: 'run-old',
        lineAccountId: 'account-1',
        scopeKey: 'account-1',
        windowStartedAt: '2026-09-19T14:20:00.000Z',
        source: 'scheduled',
        status: 'completed',
        overallStatus: 'normal',
        actorId: null,
        startedAt: '2026-09-19T14:20:00.000Z',
        completedAt: '2026-09-19T14:22:00.000Z',
        errorMessage: null,
        results: [{
          id: 'result-1',
          runId: 'run-old',
          checkKey: 'line_connection',
          status: 'normal',
          summary: 'LINE接続は正常です',
          value: null,
          threshold: null,
          source: 'account_health_logs',
          observedAt: '2026-09-03T00:00:00.000Z',
        }],
      },
      overallStatus: 'stale',
      lastCheckedAt: '2026-09-19T14:22:00.000Z',
      nextCheckAt: '2026-09-19T14:27:00.000Z',
      serverNow: '2026-09-22T00:00:00.000Z',
    },
  }
}

afterEach(() => {
  cleanup()
  healthResponse.handler = null
})

describe('根拠のない影響を断定しない', () => {
  it('実描画した異常通知に断定文言を出さない', () => {
    const view = render(
      <OperationAlertsPanel
        alerts={[
          alert({ id: 'a1', kind: 'webhook_failure', severity: 'warning', title: '外部通知の遅れ' }),
          alert({ id: 'a2', kind: 'unfollow_spike', severity: 'warning', title: 'ブロック・解除の増加' }),
          alert({ id: 'a3', kind: 'broadcast_delay', severity: 'warning', title: '配信の遅れ' }),
        ]}
        canAct={true}
        actingId={null}
        onAct={() => {}}
      />,
    )
    expect(view.container.textContent).not.toContain('外部システムへの通知が届いていません。')
    expect(view.container.textContent).not.toContain('友だちが急に減っています')
    expect(view.container.textContent).not.toContain('予約した配信が時刻どおりに出ていません。')
  })

  it('実測された注意の異常では影響を可能性として案内する', () => {
    render(<OperationAlertsPanel canManage
      alerts={[alert()]}
      failed={false}
      busyId={null}
      onAcknowledge={vi.fn()}
      onRetry={vi.fn()}
    />)

    expect(screen.getByTitle(/外部システムへの通知が届いていない可能性があります。/)).toBeTruthy()
  })

  it('友だち変化の異常でも減少を断定せず可能性として案内する', () => {
    render(<OperationAlertsPanel canManage
      alerts={[alert({ checkKey: 'friend_change', summary: '友だち数が大きく減少しています' })]}
      failed={false}
      busyId={null}
      onAcknowledge={vi.fn()}
      onRetry={vi.fn()}
    />)

    expect(screen.getByTitle(/友だちが急に減っている可能性があります/)).toBeTruthy()
    expect(screen.queryByText(/友だちが急に減っています/)).toBeNull()
  })

  it('配信の異常でも出ていないと断定せず可能性として案内する', () => {
    render(<OperationAlertsPanel canManage
      alerts={[alert({ checkKey: 'dispatch_jobs', summary: '予約配信が遅れています' })]}
      failed={false}
      busyId={null}
      onAcknowledge={vi.fn()}
      onRetry={vi.fn()}
    />)

    expect(screen.getByTitle(/予約した配信が時刻どおりに出ていない可能性があります。/)).toBeTruthy()
  })

  it('確認できていない(unknown)異常では影響の有無も未確認と出す', () => {
    render(<OperationAlertsPanel canManage
      alerts={[alert({
        severity: 'unknown',
        summary: '友だち変化の比較記録が足りません',
        checkKey: 'friend_change',
      })]}
      failed={false}
      busyId={null}
      onAcknowledge={vi.fn()}
      onRetry={vi.fn()}
    />)

    // 記録不足なのに「減っている可能性」すら断定調で出さない
    expect(screen.getByTitle(/この項目はまだ確認できていないため、影響の有無も未確認です。/)).toBeTruthy()
    expect(screen.queryByTitle(/友だちが急に減っている可能性があります/)).toBeNull()
  })
})

describe('A32-01: 期限切れ(stale)の健全性を現在の判定と混ぜない', () => {
  it('古い実行の項目は「古い確認」の札にし、帯では確かめ直しへ誘導する', async () => {
    healthResponse.handler = () => Promise.resolve(staleSnapshot())
    render(<HealthPanel canManage accountId="account-1" manualRunRequest={0} onSeverity={vi.fn()} />)

    // 古い「正常」を現在の判定として出さない。板どおり「古い確認」の札。
    // 札の文字は点と文字が別の要素なので、textContent で探す。
    const stalePills = () => [...document.querySelectorAll('span')]
      .filter((el) => el.textContent === '古い確認')
    await waitFor(() => {
      expect(stalePills().length).toBeGreaterThan(0)
    })
    expect(screen.queryByText(/全体の状態：正常/)).toBeNull()
    // 帯では期限切れと分け、自動確認の停止を疑って確かめ直しへ誘導する
    expect(screen.getByText(/前回の確認結果が期限切れです/)).toBeTruthy()
    expect(screen.getByText(/自動確認が止まっている可能性があります/)).toBeTruthy()
    expect(screen.queryByText(/次は.*に自動で確かめます/)).toBeNull()
  })

  it('期限切れの実行は、全体の判定も古い「正常」ではなく未確認として知らせる', async () => {
    // 9項目すべてが古い「正常」。期限切れを見なければ全体が正常に見えてしまう形。
    const allNormal = staleSnapshot()
    const keys = ['line_connection', 'message_quota', 'external_integrations', 'webhook', 'dispatch_jobs', 'friend_change', 'monitoring_heartbeat', 'infra_canary', 'credential_expiry'] as const
    allNormal.data.latestRun.results = keys.map((checkKey, index) => ({
      ...allNormal.data.latestRun.results[0], id: `result-${index}`, checkKey, observedAt: new Date().toISOString(),
    }))
    healthResponse.handler = () => Promise.resolve(allNormal)
    const onSeverity = vi.fn()
    render(<HealthPanel canManage accountId="account-1" manualRunRequest={0} onSeverity={onSeverity} />)
    // 読み込み中も期限切れも判定は未確認のまま。古い結果の「正常」を知らせない。
    await waitFor(() => {
      expect([...document.querySelectorAll('span')].filter((el) => el.textContent === '古い確認').length).toBeGreaterThan(0)
    })
    await act(async () => { await Promise.resolve() })
    expect(onSeverity).not.toHaveBeenCalledWith('normal')
  })

  it('期限内の実行はこれまでどおり実測の判定を出す', async () => {
    const fresh = staleSnapshot()
    fresh.data.overallStatus = 'normal'
    // 項目ごとの古さ（10分より古いと「古い確認」）に当たらないよう、観測を現在にする
    const now = new Date().toISOString()
    fresh.data.latestRun.results[0].observedAt = now
    fresh.data.lastCheckedAt = now
    healthResponse.handler = () => Promise.resolve(fresh)
    render(<HealthPanel canManage accountId="account-1" manualRunRequest={0} onSeverity={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getAllByText('LINE のアカウントとつながっているか').length).toBeGreaterThan(0)
      expect(screen.getAllByText(/正常/).length).toBeGreaterThan(0)
    })
    expect(screen.queryByText(/古い結果です/)).toBeNull()
    expect([...document.querySelectorAll('span')].filter((el) => el.textContent === '古い確認').length).toBe(0)
  })
})
