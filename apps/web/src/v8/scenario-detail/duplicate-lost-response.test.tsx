// @vitest-environment happy-dom
/*
 * 複製の返事だけが届かなかった時の動きを、送った通信の中身で確かめる。
 * サーバーでは作れているかもしれないので、消さない・番号を戻さない・自動で作り直さない。
 * もう一度押すと同じ操作の鍵を送り、サーバーが2つ目を作らないようにする。
 */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'

const notify = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/toast', () => ({ notifyToast: notify }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }) }))
vi.mock('@/v8/scenarios', async () => await import('@/v8/scenarios/write-access'))
import { useScenarioCopy } from './use-scenario-copy'
import { useScenarioStepActions } from './use-scenario-step-actions'

type Sent = { method: string; path: string; key: string | null; body: unknown }
let sent: Sent[] = []
/** 返事が届かない口。サーバーが作り終えた後に回線が切れた形にする。 */
let lost: (path: string) => boolean = () => false
const step = (n: number) => ({ id: `step-${n}`, stepOrder: n, messageType: 'text', messageContent: `本文${n}`, delayMinutes: n, afterSend: 'continue' })
const scenario = {
  id: 'sc-1', name: '元', description: null, triggerType: 'manual', triggerTagId: null, lineAccountId: 'acc-1',
  isActive: false, deliveryMode: 'relative', allowConcurrent: true, folderId: null, contentRevision: 7, steps: [step(1), step(2)],
}
const action = { id: 'act-1', hook: 'completed', stepId: null, choiceIndex: null, actionType: 'add_tag', config: { tagId: 't' }, condition: null, repeatOnRefire: false, sortOrder: 0 }

beforeEach(() => {
  sent = []; lost = () => false; notify.mockReset()
  rememberStaffIdentity({ id: 'person', role: 'owner', permissionKeys: [] } as unknown as StaffMember)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname, method = init?.method ?? 'GET'
    if (path === '/api/client-errors') return Response.json({ success: true })
    if (method !== 'GET') sent.push({ method, path, key: new Headers(init?.headers).get('Idempotency-Key'), body: init?.body ? JSON.parse(String(init.body)) : null })
    if (method !== 'GET' && lost(path)) throw new TypeError('Failed to fetch')
    const data = path === '/api/scenarios/sc-1/actions' ? [action] : path.endsWith('/actions') ? [] : path.endsWith('/triggers') ? [] : { ...scenario, id: 'copy-1', steps: [] }
    return Response.json({ success: true, data })
  }))
})
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.unstubAllGlobals() })

const noop = vi.fn()
const setters = (names: string[]) => Object.fromEntries(names.map((name) => [name, vi.fn()]))

it('シナリオの複製の返事が届かなくても、コピーを消さず、作れたか確認できないと知らせる', async () => {
  lost = (path) => /\/(actions|duplicate)$/.test(path)
  const props = {
    scenario, id: 'sc-1', duplicating: false, duplicateRemainder: null, discardingDuplicate: false, deletingScenario: false,
    sortedSteps: scenario.steps, deliveryMode: 'relative', deleteConfirmation: null, deleteConfirmationValid: () => false,
    refreshDeleteConfirmation: noop, router: { push: noop }, saveErrors: { capture: () => false },
    ...setters(['setDuplicating', 'setError', 'setDuplicateError', 'setDuplicateRemainder', 'setDuplicateOpen', 'setDiscardingDuplicate', 'setDiscardDuplicateError', 'setDiscardDuplicateOpen', 'setDeletingScenario', 'setDeleteScenarioError', 'setDeleteScenarioOpen']),
  }
  const { result } = renderHook(() => useScenarioCopy(props as never))
  await act(async () => { await result.current.handleDuplicate('コピー') })
  expect(sent.filter(({ method }) => method === 'DELETE')).toEqual([])
  expect(sent.length).toBeGreaterThan(0)
  const setDuplicateError = (props as unknown as { setDuplicateError: ReturnType<typeof vi.fn> }).setDuplicateError
  expect(setDuplicateError.mock.lastCall?.[0]).toContain('作れたか確認できませんでした')
  const first = sent[0]
  await act(async () => { await result.current.handleDuplicate('コピー') })
  expect(sent.map(({ path, body, key }) => ({ path, body, key }))).toEqual([
    { path: '/api/scenarios/sc-1/duplicate', body: { name: 'コピー' }, key: first.key },
    { path: '/api/scenarios/sc-1/duplicate', body: { name: 'コピー' }, key: first.key },
  ])
  expect(first.key).toMatch(/^[0-9a-f-]{36}$/)
})

it('通の複製の返事が届かなくても、番号を戻さず、読み直して知らせる', async () => {
  lost = (path) => /\/(steps|duplicate)$/.test(path)
  const loadScenario = vi.fn(async () => {})
  const props = {
    scenario, id: 'sc-1', sortedSteps: scenario.steps, deliveryMode: 'relative', duplicatingStepId: null, loadScenario, reloadStats: noop,
    saveErrors: { capture: () => false }, stepDraft: { clear: noop }, stepFields: { reset: noop },
    ...setters(['setStepForm', 'setEditingStepId', 'setShowStepForm', 'setInsertAfter', 'setStepError', 'setStepFormNonce', 'setKindState', 'setStepSaving', 'setDuplicatingStepId', 'setDeletingStepId', 'setDeleteStepError', 'setDeleteStepTarget', 'setError']),
  }
  const { result } = renderHook(() => useScenarioStepActions(props as never))
  await act(async () => { await result.current.handleDuplicateStep(scenario.steps[0] as never) })
  expect(sent.filter(({ path }) => path.endsWith('/reorder'))).toEqual([])
  expect(sent).toEqual([{ method: 'POST', path: '/api/scenarios/sc-1/steps/step-1/duplicate', key: expect.any(String), body: { expectedContentRevision: 7 } }])
  expect(loadScenario).toHaveBeenCalledExactlyOnceWith(true)
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('作れたか確認できませんでした'), { tone: 'error' })
})
