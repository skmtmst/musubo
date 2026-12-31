// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, type EcNotificationRun, type EcNotificationRunList } from '@/lib/api'
import NotificationRunList from '@/v8/settings/line-notifications/runs-tab'

// 今年の日付は年を省いて出す。期待値と同じ2026年に時計を置く。
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T03:00:00Z') }) })
afterEach(() => { vi.useRealTimers() })

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

// createRoot/actがhappy-dom環境をReactのact対応と認識するための明示フラグ。
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

/*
 * 司令塔差し戻し: account切替のレンダーからuseEffect(load)が動くまでの窓で、
 * 前アカウントの再試行応答がnotice・retrying・reload(読み直し)をあとの
 * アカウントへ反映できていた。ここでは実コンポーネントをmountし、Promiseの
 * resolveとレンダーの前後関係を直接組み立てて、その窓を固定する。
 */

type DeliveriesResult = Awaited<ReturnType<typeof api.lineNotifications.deliveries>>
type RetryResult = Awaited<ReturnType<typeof api.lineNotifications.retryDelivery>>
type StaffMeResult = Awaited<ReturnType<typeof api.staff.me>>

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void }

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  promise.catch(() => {})
  return { promise, resolve, reject }
}

function run(id: string, overrides: Partial<EcNotificationRun> = {}): EcNotificationRun {
  return {
    id,
    recipientType: 'customer',
    notificationName: '発送のお知らせ',
    source: 'EC連携',
    sourceEventId: `event-${id}`,
    friendId: `friend-${id}`,
    friendName: `顧客 ${id}`,
    orderNumber: `NEN-${id}`,
    channel: 'line',
    status: 'failed',
    reason: 'LINE APIが一時的に受け付けませんでした',
    receivedAt: '2026-09-09T11:00:00+09:00',
    acceptedAt: null,
    attemptCount: 1,
    nextRetryAt: null,
    clickedAt: null,
    version: 1,
    executionMode: 'automatic',
    retryAvailable: true,
    recordVersion: 1,
    providerStatus: null,
    ...overrides,
  }
}

function list(items: EcNotificationRun[], failed: number): EcNotificationRunList {
  return {
    items,
    summary: { accepted: 0, failed, excluded: 0, pending: 0 },
    coverage: {
      source: 'notification_delivery_ledger',
      unassignedHistoricalRowsExcluded: true,
      attemptHistoryAvailable: true,
      retryAvailable: true,
    },
  }
}

function ok(items: EcNotificationRun[], failed: number): DeliveriesResult {
  return { success: true, data: list(items, failed), pagination: { total: items.length, limit: 20, offset: 0 } }
}

let container: HTMLDivElement | null = null
let root: Root | null = null
const originalDeliveries = api.lineNotifications.deliveries
const originalRetryDelivery = api.lineNotifications.retryDelivery
const originalStaffMe = api.staff.me

afterEach(() => {
  api.lineNotifications.deliveries = originalDeliveries
  api.lineNotifications.retryDelivery = originalRetryDelivery
  api.staff.me = originalStaffMe
  if (root) act(() => { root!.unmount() })
  if (container) container.remove()
  root = null
  container = null
  vi.restoreAllMocks()
})

function mount() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  return { container, root }
}

/** マイクロタスクだけを流す。useEffectで走るpassive effect(マクロタスク)は流さない。 */
async function drainMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

/*
 * `root.render` をactで包まずに生で呼ぶと、Reactはcommit(DOMへの反映)と
 * passive effectのflush(loadを呼ぶuseEffect)を別のタスクとして積む。
 * MutationObserverのコールバックはDOM変異の直後にマイクロタスクとして
 * 呼ばれる。passive effectはさらに後のマクロタスクでしか動かないため
 * （固定回数のtick待ちは実行環境の負荷でcommitとeffect-flushが同じtickへ
 * 丸まり不安定だった）、commit直後のこの1点で必ず「commitは終わっている・
 * useEffect(load)はまだ動いていない」瞬間を捕まえられる。
 */
function waitForCommit(container: HTMLDivElement): Promise<void> {
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      observer.disconnect()
      resolve()
    })
    observer.observe(container, { attributes: true, subtree: true, childList: true, characterData: true })
  })
}

async function setup() {
  window.history.replaceState(null, '', '/line-notifications?tab=failures')
  window.dispatchEvent(new PopStateEvent('popstate'))
  // 店長権限を即答にしておき、再試行ボタンを常に出す。
  api.staff.me = vi.fn(async (): Promise<StaffMeResult> => ({
    success: true,
    data: {
      id: 'staff-1',
      name: '店長',
      email: null,
      role: 'owner',
      lineLinked: false,
      twoFactorEnabled: false,
      isActive: true,
      permissionKeys: [],
      notificationPreferences: {},
      inviteStatus: 'active',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      assignedLineAccountId: null,
      canAccessDescendantAccounts: true,
    },
  })) as typeof api.staff.me

  const deliveryDeferreds = new Map<string, Deferred<DeliveriesResult>[]>()
  const deliveryCalls: Array<{ lineAccountId: string }> = []
  api.lineNotifications.deliveries = vi.fn((params: { lineAccountId: string }) => {
    deliveryCalls.push({ lineAccountId: params.lineAccountId })
    const d = deferred<DeliveriesResult>()
    const bucket = deliveryDeferreds.get(params.lineAccountId) ?? []
    bucket.push(d)
    deliveryDeferreds.set(params.lineAccountId, bucket)
    return d.promise
  }) as typeof api.lineNotifications.deliveries

  const retryDeferreds: Deferred<RetryResult>[] = []
  api.lineNotifications.retryDelivery = vi.fn(() => {
    const d = deferred<RetryResult>()
    retryDeferreds.push(d)
    return d.promise
  }) as typeof api.lineNotifications.retryDelivery

  const { container, root } = mount()

  await act(async () => {
    root.render(<NotificationRunList lineAccountId="account-a" mode="failures" />)
  })
  await act(async () => { await drainMicrotasks() })

  const nextDelivery = (accountId: string, index = 0): Deferred<DeliveriesResult> => {
    const bucket = deliveryDeferreds.get(accountId)
    const item = bucket?.[index]
    if (!item) throw new Error(`${accountId} 向けの deliveries 呼び出しが見つかりません`)
    return item
  }

  return { container, root, deliveryCalls, nextDelivery, retryDeferreds }
}

function retryButton(container: HTMLDivElement): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll('[role="dialog"] button')).find((el) => el.textContent?.trim() === '送信を再試行する')
  if (!button) throw new Error('再試行ボタンが見つかりません')
  return button as HTMLButtonElement
}

async function openDetail(container: HTMLDivElement) {
  const button = container.querySelector('button[title$="の記録の詳細を開く"]') as HTMLButtonElement
  if (!button) throw new Error('記録を開くボタンが見つかりません')
  await act(async () => { button.click(); await drainMicrotasks() })
}

function noticeText(container: HTMLDivElement): string | null {
  const candidate = container.querySelector('[data-design-part="notice"][role="status"], [data-design-part="notice"][role="alert"]')
  return candidate ? candidate.textContent : null
}

describe('LINE通知一覧のReact実mount試験', () => {
  it('LINEの受付を到達や既読と言い切らず、受付の状態を表示する', async () => {
    const { container, nextDelivery } = await setup()
    await act(async () => {
      nextDelivery('account-a').resolve(ok([run('受付', { status: 'accepted', acceptedAt: '2026-09-09T11:01:00+09:00', retryAvailable: false })], 0))
      await drainMicrotasks()
    })
    expect(container.textContent).toContain('個人の既読は見られません')
    await openDetail(container)
    const detail = document.querySelector('[role="dialog"]')!
    expect(detail.textContent).toContain('LINEが受け付けました')
    expect(detail.textContent).not.toContain('届きました')
    expect(detail.textContent).not.toContain('開きました')
  })

  it('失敗の行から詳細を開き、試行履歴・次回時刻・対応済み状態を表示する', async () => {
    const { container, nextDelivery } = await setup()
    const detailed = Object.assign(run('詳細'), {
      nextRetryAt: '2026-09-09T12:00:00+09:00',
      resolved: true,
      resolvedAt: '2026-09-09T11:30:00+09:00',
      resolvedBy: '店長',
      retryAvailable: false,
      attemptHistory: [{
        number: 2,
        outcome: 'retry_wait',
        attemptedAt: '2026-09-09T11:05:00+09:00',
        providerRequestId: null,
        errorCode: 'provider_response_unknown',
        error: 'LINEの応答を確認できません',
      }],
    })
    await act(async () => {
      nextDelivery('account-a').resolve(ok([detailed], 0))
      await drainMicrotasks()
    })
    await openDetail(container)
    const detailBody = document.querySelector('[role="dialog"]')!
    expect(detailBody.textContent).toContain('次の再試行 09/09 12:00')
    expect(detailBody.textContent).toContain('対応済み 09/09 11:30')
    expect(detailBody.textContent).toContain('／店長')
    expect(detailBody.querySelector('[aria-label="試行の履歴"]')?.textContent).toContain('LINEの応答を確認できません')
    expect(detailBody.textContent).toContain('未対応に戻す')
    expect(detailBody.textContent).not.toContain('送信を再試行')
    expect(container.textContent).not.toContain('項目が追加された後に表示します')
  })

  it('同じ店の再送成功は通知して一覧を読み直す', async () => {
    const { container, deliveryCalls, nextDelivery, retryDeferreds } = await setup()
    await act(async () => { nextDelivery('account-a').resolve(ok([run('通常')], 1)); await drainMicrotasks() })
    await openDetail(container)
    await act(async () => { retryButton(container).click() })
    await act(async () => { retryDeferreds[0].resolve({ success: true } as RetryResult); await drainMicrotasks() })
    expect(noticeText(container)).toContain('同じ通知の送信を安全に再試行しました。')
    expect(deliveryCalls).toEqual([{ lineAccountId: 'account-a' }, { lineAccountId: 'account-a' }])
    await act(async () => { nextDelivery('account-a', 1).resolve(ok([], 0)); await drainMicrotasks() })
    expect(container.textContent).toContain('送れなかったお知らせはありません')
  })

  it.each([
    ['success', 200, null] as const,
    ['403', 403, '送信の再試行は店長だけができます。'] as const,
    ['409', 409, 'ほかの担当者が先に再試行しました。最新の記録を読み直してください。'] as const,
    ['500', 500, '送信を再試行できませんでした。時間をおいて読み直してください。'] as const,
  ])('Bのレンダーは終わりuseEffect(load)がまだ動いていない瞬間にAが%sで戻っても、Bには漏れず、Aの読み直しも始めない', async (_label, status, failureText) => {
    const { container, deliveryCalls, nextDelivery, retryDeferreds } = await setup()

    await act(async () => {
      nextDelivery('account-a').resolve(ok([run('Aの通知')], 7))
      await drainMicrotasks()
    })
    expect(container.textContent).toContain('顧客 Aの通知')

    await openDetail(container)
    await act(async () => { retryButton(container).click() })
    expect(retryDeferreds).toHaveLength(1)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('再試行中')

    // actで包まない生のrender。commit直後にMutationObserverで止めると、
    // 「Bのレンダーはcommit済み・loadを呼ぶuseEffectはまだ未実行」という
    // 司令塔差し戻しの窓に正確に止まる。
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const committed = waitForCommit(container)
    root!.render(<NotificationRunList lineAccountId="account-b" mode="failures" />)
    await committed

    // Bのcommitは終わっている(表示は切り替わっている)。
    expect(container.querySelector('[data-list-state]')?.getAttribute('data-list-state')).toBe('loading')
    // だがuseEffect(load)はまだ動いていない。deliveriesはAの1回だけ。
    expect(deliveryCalls).toHaveLength(1)

    // まさにこの窓でAの再試行の応答が戻る。
    if (status === 200) {
      retryDeferreds[0].resolve({ success: true } as RetryResult)
    } else {
      retryDeferreds[0].reject(new ApiError(status, 'retry failed'))
    }
    await drainMicrotasks()
    errorSpy.mockRestore()

    // Aの再試行は処理されたが、Bの画面には知らせが出ない。
    expect(noticeText(container)).toBeNull()
    // Aの読み直しは始めない。Bのloadもまだ始まっていない。
    expect(deliveryCalls).toHaveLength(1)
    if (failureText) expect(container.textContent).not.toContain(failureText)

    // ここで初めてBのuseEffect(load)を実際に動かす。
    await act(async () => { await drainMicrotasks() })
    expect(deliveryCalls).toEqual([{ lineAccountId: 'account-a' }, { lineAccountId: 'account-b' }])
    expect(noticeText(container)).toBeNull()

    await act(async () => {
      nextDelivery('account-b').resolve(ok([run('Bの通知')], 2))
      await drainMicrotasks()
    })
    expect(container.textContent).toContain('顧客 Bの通知')
    expect(container.textContent).not.toContain('顧客 Aの通知')
    expect(noticeText(container)).toBeNull()
  })

  it('Aの再試行が保留中にBへ切替え、B自身のuseEffectが先に動いた後でAが成功しても、Bの遅延成功を上書きしない', async () => {
    const { container, deliveryCalls, nextDelivery, retryDeferreds } = await setup()

    await act(async () => {
      nextDelivery('account-a').resolve(ok([run('Aの通知')], 7))
      await drainMicrotasks()
    })

    await openDetail(container)
    await act(async () => { retryButton(container).click() })

    // 今度はBのuseEffectまで先に流し切ってから、Aの応答を戻す
    // （「B effect後のA応答」の順を試す）。
    await act(async () => {
      root!.render(<NotificationRunList lineAccountId="account-b" mode="failures" />)
      await drainMicrotasks()
    })
    expect(deliveryCalls).toEqual([{ lineAccountId: 'account-a' }, { lineAccountId: 'account-b' }])

    await act(async () => {
      retryDeferreds[0].resolve({ success: true } as RetryResult)
      await drainMicrotasks()
    })
    expect(noticeText(container)).toBeNull()
    // Aの読み直しは始めない。deliveriesはA・Bの2回のまま。
    expect(deliveryCalls).toHaveLength(2)

    // Bの本来の応答は、遅れて届いても正しく反映される。
    await act(async () => {
      nextDelivery('account-b').resolve(ok([run('B遅延成功')], 3))
      await drainMicrotasks()
    })
    expect(container.textContent).toContain('顧客 B遅延成功')
    expect(container.textContent).not.toContain('顧客 Aの通知')
  })
})
