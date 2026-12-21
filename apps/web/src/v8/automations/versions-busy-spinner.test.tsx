// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  account: 'account-1',
  get: vi.fn(),
  list: vi.fn(),
  createDraft: vi.fn(),
  publish: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('id=action-1'),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: state.account, accounts: [{ id: 'account-1', name: '本店' }], loading: false }),
}))
vi.mock('./shell', () => ({ useAutomationManage: () => true }))
vi.mock('@/lib/use-manual-href', () => ({ useManualHref: () => null }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      commonActions: {
        ...actual.api.commonActions,
        get: state.get,
        list: state.list,
        createDraft: state.createDraft,
        publish: state.publish,
      },
    },
  }
})

import Versions from './versions'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  state.account = 'account-1'
  state.get.mockReset()
  state.list.mockReset().mockResolvedValue({ success: true, data: [] })
  state.createDraft.mockReset()
  state.publish.mockReset()
})

afterEach(cleanup)

describe('共通アクションの版履歴ボタン処理中スピナーと連動防止', () => {
  it('複数版があるとき、1行の「この版から新しい版」を押すとその行だけスピナーが出て、他行や上部ボタンは連動して回らず、失敗時に戻る', async () => {
    state.get.mockResolvedValue({
      success: true,
      data: {
        id: 'action-1',
        name: 'テストアクション',
        status: 'active',
        currentDraftVersionId: null,
        currentPublishedVersionId: 'v2',
        versions: [
          { id: 'v2', versionNumber: 2, status: 'published', actions: [], draftRevision: 1, publishedAt: '2026-02-01' },
          { id: 'v1', versionNumber: 1, status: 'published', actions: [], draftRevision: 1, publishedAt: '2026-01-01' },
        ],
        bindings: [],
      },
    })

    const hold = deferred<never>()
    state.createDraft.mockReturnValueOnce(hold.promise)

    render(<Versions />)
    const topCreateBtn = await screen.findByRole('button', { name: '前の版から新版を作る' })
    const copyBtns = screen.getAllByRole('button', { name: 'この版から新しい版' })
    expect(copyBtns).toHaveLength(2)

    fireEvent.click(copyBtns[0])
    fireEvent.click(copyBtns[0])

    expect(state.createDraft).toHaveBeenCalledTimes(1)
    expect(copyBtns[0].getAttribute('aria-busy')).toBe('true')
    expect(copyBtns[0].textContent).toContain('作成中…')

    // 他の行の「この版から新しい版」および上部「前の版から新版を作る」は連動して回らない
    expect(copyBtns[1].getAttribute('aria-busy')).toBeNull()
    expect(copyBtns[1].textContent).toContain('この版から新しい版')
    expect(topCreateBtn.getAttribute('aria-busy')).toBeNull()
    expect(topCreateBtn.textContent).toContain('前の版から新版を作る')

    await act(async () => {
      hold.reject(new Error('作成失敗'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(copyBtns[0].getAttribute('aria-busy')).toBeNull()
      expect((copyBtns[0] as HTMLButtonElement).disabled).toBe(false)
      expect(copyBtns[0].textContent).toContain('この版から新しい版')
    })
  })

  it('下書き版の「公開する」と上部帯「月次件数をもう一度読み込む」で処理中にスピナーが出て完了後に消える', async () => {
    state.get.mockResolvedValue({
      success: true,
      data: {
        id: 'action-1',
        name: 'テストアクション',
        status: 'active',
        currentDraftVersionId: 'v2',
        currentPublishedVersionId: 'v1',
        versions: [
          { id: 'v2', versionNumber: 2, status: 'draft', actions: [], draftRevision: 3, publishedAt: null },
          { id: 'v1', versionNumber: 1, status: 'published', actions: [], draftRevision: 1, publishedAt: '2026-01-01' },
        ],
        bindings: [],
      },
    })
    state.list.mockRejectedValueOnce(new Error('集計失敗'))

    render(<Versions />)
    const retrySummaryBtn = await screen.findByRole('button', { name: '月次件数をもう一度読み込む' })
    const summaryHold = deferred<{ success: boolean; data: never[] }>()
    state.list.mockReturnValueOnce(summaryHold.promise)

    fireEvent.click(retrySummaryBtn)
    expect(retrySummaryBtn.getAttribute('aria-busy')).toBe('true')
    expect(retrySummaryBtn.textContent).toContain('読み込んでいます…')

    await act(async () => {
      summaryHold.resolve({ success: true, data: [] })
      await summaryHold.promise
    })

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '月次件数をもう一度読み込む' })).toBeNull()
    })

    const publishBtn = screen.getByRole('button', { name: '公開する' })
    const publishHold = deferred<{ success: boolean; data: object }>()
    state.publish.mockReturnValueOnce(publishHold.promise)

    fireEvent.click(publishBtn)
    fireEvent.click(publishBtn)

    expect(state.publish).toHaveBeenCalledTimes(1)
    expect(publishBtn.getAttribute('aria-busy')).toBe('true')
    expect(publishBtn.textContent).toContain('公開中…')

    await act(async () => {
      publishHold.reject(new Error('公開失敗'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(publishBtn.getAttribute('aria-busy')).toBeNull()
      expect((publishBtn as HTMLButtonElement).disabled).toBe(false)
    })
  })
})
