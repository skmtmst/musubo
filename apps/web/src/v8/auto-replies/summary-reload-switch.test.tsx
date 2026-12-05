// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'

const fx = vi.hoisted(() => ({
  accountId: 'acc-a',
  listReplies: vi.fn(),
  listTemplates: vi.fn(),
  summary: vi.fn(),
  listFolders: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fx.accountId,
    accounts: [{ id: 'acc-a', name: '本店' }, { id: 'acc-b', name: '支店' }],
    loading: false,
  }),
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      autoReplies: { ...actual.api.autoReplies, list: fx.listReplies, summary: fx.summary },
      templates: { ...actual.api.templates, list: fx.listTemplates },
      folders: { ...actual.api.folders, list: fx.listFolders },
    },
  }
})

import AutoRepliesListV8 from './list'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  flushListUrlState()
  window.history.replaceState(null, '', '/auto-replies')
  vi.clearAllMocks()
  fx.accountId = 'acc-a'
  fx.listReplies.mockResolvedValue({ success: true, data: [] })
  fx.listTemplates.mockResolvedValue({ success: true, data: [] })
  fx.listFolders.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
})

describe('自動応答一覧の集計再読み込みロックとアカウント切り替え', () => {
  it('集計の再読み込み中にアカウントを切り替えても、新しいアカウントで再読み込みでき、遅れて完了した旧要求が新ロックや表示を壊さない', async () => {
    const pendingReloadA = deferred<{ success: true; data: { conflictCount: number; dispatchStopped: boolean } }>()
    const pendingReloadB = deferred<{ success: true; data: { conflictCount: number; dispatchStopped: boolean } }>()

    let callsA = 0
    let callsB = 0
    fx.summary.mockImplementation((accountId: string) => {
      if (accountId === 'acc-a') {
        callsA += 1
        if (callsA === 1) return Promise.reject(new Error('summary a initial failed'))
        return pendingReloadA.promise
      }
      if (accountId === 'acc-b') {
        callsB += 1
        if (callsB === 1) return Promise.reject(new Error('summary b initial failed'))
        return pendingReloadB.promise
      }
      throw new Error(`unexpected accountId: ${accountId}`)
    })

    const view = render(<AutoRepliesListV8 />)
    const retryA = await screen.findByRole('button', { name: '状態を確認し直す' })
    fireEvent.click(retryA)
    expect(callsA).toBe(2)

    // acc-a の再読み込みが未完了のまま acc-b へ切り替え
    fx.accountId = 'acc-b'
    view.rerender(<AutoRepliesListV8 />)

    // acc-b の初回集計が失敗した後、ロックが残らず「状態を確認し直す」で acc-b の再読み込みを開始できる
    await screen.findByText('自動応答全体の送信状態を確認できません。')
    const retryB = await screen.findByRole('button', { name: '状態を確認し直す' })
    fireEvent.click(retryB)
    expect(callsB).toBe(2)

    // acc-b の再読み込み中に遅れて acc-a の旧要求が完了しても、acc-b の表示やロックを壊さない
    await act(async () => {
      pendingReloadA.resolve({ success: true, data: { conflictCount: 9, dispatchStopped: true } })
    })
    expect(screen.queryByText('停止中です。いま自動応答は送られません。')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /確認中|状態を確認し直す/ }))
    expect(callsB).toBe(2)

    // acc-b の要求が完了したら表示が更新され、ロックも解除される
    await act(async () => {
      pendingReloadB.resolve({ success: true, data: { conflictCount: 0, dispatchStopped: false } })
    })
    expect(await screen.findByText('確認できる自動応答に、有効なルールはありません。')).toBeTruthy()
  })
})
