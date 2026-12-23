// @vitest-environment happy-dom
/*
 * 受信箱の担当者の欄（右の欄の「担当者を変える」・絞り込みの「担当者で絞り込む」・保存する検索の「保存する担当者」）は、
 * 担当者の一覧の読み込み中・失敗の時に、選んだ担当者を「今は選べません」と言わない。読めなかった時は窓から読み直せる。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('next/navigation', async original => ({ ...await original<typeof import('next/navigation')>(), useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

const mocks = vi.hoisted(() => ({
  role: 'owner',
  update: vi.fn(),
  get: vi.fn(),
  addTag: vi.fn(),
  removeTag: vi.fn(),
  orders: vi.fn(),
  metadata: vi.fn(),
}))

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const ok = <T,>(data: T) => Promise.resolve({ success: true as const, data })
  return {
    ...actual,
    api: {
      staff: { me: async () => ({ success: true, data: { role: mocks.role, permissionViewKeys: ['/chats', '/friends'] } }) },
      friends: {
        get: (id: string) => ok({
          id, originalId: 'friend-0', displayName: 'Kyohei Yamamoto', pictureUrl: null, isFollowing: true, metadata: {},
          realName: '山本 恭平', systemDisplayName: null, refCode: null, firstTrackedLinkName: null,
          createdAt: '2025-08-13T15:00:00.000Z', formSubmissions: [], formSubmissionTotal: 0,
          tags: [{ id: 'tag-a', name: '未契約', color: '#8B938D' }],
        }),
        mileage: () => ok({ summary: { programName: 'm', available: 0, pending: 0 }, history: [] }),
        richMenu: () => ok({ id: null, name: null, isDefault: true }),
        upcoming: () => ok({ nextBooking: null, nextAutoDelivery: null }),
        addTag: mocks.addTag,
        removeTag: mocks.removeTag,
        updateMetadata: mocks.metadata,
      },
      friendFields: { forFriend: () => ok({ items: [] }) },
      tags: { list: () => ok([
        { id: 'tag-a', name: '未契約', color: '#8B938D', manualAssignmentAllowed: true, status: 'active' },
        { id: 'tag-b', name: 'VIP', color: '#8B938D' },
      ]), create: vi.fn() },
      ecCommerce: { orders: mocks.orders },
      chats: { update: mocks.update, get: mocks.get },
    },
  }
})
vi.mock('@/v8/booking/prepay-badge', () => ({ default: () => null }))
/* 選ぶ欄は共通 Select（listbox）。ここで見たいのは選んだ後の保存なので、素の select にする。 */
vi.mock('@/components/shared/select', () => ({
  default: ({ 'aria-label': label, id, value, onChange, options }: {
    'aria-label'?: string; id?: string; value: string; onChange: (value: string) => void
    options: Array<{ value: string; label: string }>
  }) => React.createElement('select', { 'aria-label': label, id, value, onChange: (e: { target: { value: string } }) => onChange(e.target.value) },
    options.map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label))),
}))

import FriendInfoSidebar from './friend-info-sidebar'
import InboxFilterPanel from './inbox-filter-panel'
import SavedViewDialog from './saved-view-dialog'
import { fireEvent, screen, within } from '@testing-library/react'

let host: HTMLDivElement
let root: Root

async function eventually(check: () => void) {
  let last: unknown
  for (let i = 0; i < 60; i += 1) {
    try { check(); return } catch (error) { last = error }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  }
  throw last
}

const fieldText = (label: string) => (document.querySelector(`[aria-label="${label}"]`)?.closest('[data-entity-picker-field]') as HTMLElement | null)?.textContent ?? ''

async function openRetry(label: string) {
  await act(async () => { fireEvent.click(document.querySelector(`button[aria-label="${label}"]`)!) })
  const dialogs = screen.getAllByRole('dialog')
  await act(async () => { fireEvent.click(within(dialogs[dialogs.length - 1]).getByRole('button', { name: 'もう一度読み込む' })) })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.role = 'owner'
  mocks.orders.mockResolvedValue({ success: true, data: { items: [] } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('右の欄の担当者を変える', () => {
  async function renderSidebar(operatorsStatus: 'loading' | 'error' | 'ready', operators: Array<{ id: string; name: string }>, onRetryOperators = vi.fn()) {
    await act(async () => {
      root.render(<FriendInfoSidebar friendId="friend-0" chatId="friend-0" accountId="account-a" revision={3} chatStatus={{ status: 'unread', notes: null }}
        operators={operators} operatorsStatus={operatorsStatus} onRetryOperators={onRetryOperators} operatorId="op-k" />)
    })
    await eventually(() => expect(host.querySelector('button[aria-label="対応を編集"]')).toBeTruthy())
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="対応を編集"]')?.click() })
    await eventually(() => expect(host.querySelector('[aria-label="担当者を変える"]')).toBeTruthy())
    return onRetryOperators
  }

  it('読み込み中は「今は選べません」と言わない', async () => {
    await renderSidebar('loading', [])
    expect(fieldText('担当者を変える')).toContain('読み込み中')
  })

  it('読めなかった時は失敗と出し、窓の「もう一度読み込む」で読み直す', async () => {
    const retry = await renderSidebar('error', [])
    expect(fieldText('担当者を変える')).toContain('担当者を読み込めませんでした')
    await openRetry('担当者を変える')
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('読み終えて担当者が無い時だけ、選び直しを求める', async () => {
    await renderSidebar('ready', [{ id: 'op-m', name: 'Masato' }])
    expect(fieldText('担当者を変える')).toContain('担当者は今は選べません')
  })
})

describe('絞り込みの担当者で絞り込む', () => {
  async function renderPanel(operatorsStatus: 'loading' | 'error' | 'ready', onRetryOperators = vi.fn()) {
    await act(async () => {
      root.render(<InboxFilterPanel open value={{ status: 'all', assignee: 'op-k', channel: 'all', unreadOnly: false, quickFilter: 'all' }}
        operators={[]} operatorsStatus={operatorsStatus} onRetryOperators={onRetryOperators} onChange={vi.fn()} onClose={vi.fn()} onReset={vi.fn()} />)
    })
    return onRetryOperators
  }

  it('読み込み中は「今は選べません」と言わない', async () => {
    await renderPanel('loading')
    expect(fieldText('担当者で絞り込む')).toContain('読み込み中')
  })

  it('読めなかった時は失敗と出し、窓の「もう一度読み込む」で読み直す', async () => {
    const retry = await renderPanel('error')
    expect(fieldText('担当者で絞り込む')).toContain('担当者を読み込めませんでした')
    await openRetry('担当者で絞り込む')
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('読み終えて担当者が無い時だけ、選び直しを求める', async () => {
    await renderPanel('ready')
    expect(fieldText('担当者で絞り込む')).toContain('担当者は今は選べません')
  })
})

describe('保存する検索の保存する担当者', () => {
  async function renderDialog(operatorsStatus: 'loading' | 'error' | 'ready', onRetryOperators = vi.fn()) {
    await act(async () => {
      root.render(<SavedViewDialog open initialValue={{ status: 'all', quickFilter: 'all', channel: 'all', assignee: 'op-k', unreadOnly: false, favorite: false }}
        operators={[]} operatorsStatus={operatorsStatus} onRetryOperators={onRetryOperators} existingNames={[]} saving={false} onSave={vi.fn(async () => ({ success: true as const }))} onClose={vi.fn()} />)
    })
    return onRetryOperators
  }

  it('読み込み中は「今は選べません」と言わない', async () => {
    await renderDialog('loading')
    expect(fieldText('保存する担当者')).toContain('読み込み中')
  })

  it('読めなかった時は失敗と出し、窓の「もう一度読み込む」で読み直す', async () => {
    const retry = await renderDialog('error')
    expect(fieldText('保存する担当者')).toContain('担当者を読み込めませんでした')
    await openRetry('保存する担当者')
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('読み終えて担当者が無い時だけ、選び直しを求める', async () => {
    await renderDialog('ready')
    expect(fieldText('保存する担当者')).toContain('担当者は今は選べません')
  })
})

describe('担当者を読めない時に選べる固定の項目', () => {
  const pickerOf = async (label: string) => {
    await act(async () => { fireEvent.click(document.querySelector(`button[aria-label="${label}"]`)!) })
    const dialogs = screen.getAllByRole('dialog')
    return dialogs[dialogs.length - 1]
  }

  it('右の欄は、失敗を出したまま「未割り当て」を選べ、読めていない担当者は並べない', async () => {
    const view = await (async () => {
      await act(async () => {
        root.render(<FriendInfoSidebar friendId="friend-0" chatId="friend-0" accountId="account-a" revision={3} chatStatus={{ status: 'unread', notes: null }}
          operators={[{ id: 'op-old', name: '前の担当者' }]} operatorsStatus="error" onRetryOperators={vi.fn()} operatorId="op-k" />)
      })
      await eventually(() => expect(host.querySelector('button[aria-label="対応を編集"]')).toBeTruthy())
      await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="対応を編集"]')?.click() })
      await eventually(() => expect(host.querySelector('[aria-label="担当者を変える"]')).toBeTruthy())
      return pickerOf('担当者を変える')
    })()
    expect(within(view).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    expect(within(view).getByRole('radio', { name: '未割り当て' })).toBeTruthy()
    expect(within(view).queryByRole('radio', { name: '前の担当者' })).toBeNull()
  })

  it('絞り込みの窓は、失敗を出したまま「未割り当て」を選べる', async () => {
    await act(async () => {
      root.render(<InboxFilterPanel open value={{ status: 'all', assignee: 'op-k', channel: 'all', unreadOnly: false, quickFilter: 'all' }}
        operators={[{ id: 'op-old', name: '前の担当者' }]} operatorsStatus="error" onRetryOperators={vi.fn()} onChange={vi.fn()} onClose={vi.fn()} onReset={vi.fn()} />)
    })
    const picker = await pickerOf('担当者で絞り込む')
    expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    expect(within(picker).getByRole('radio', { name: /^未割り当て/ })).toBeTruthy()
    expect(within(picker).queryByRole('radio', { name: /前の担当者/ })).toBeNull()
  })

  it('保存する表示は、失敗を出したまま「未割り当て」を選べる', async () => {
    await act(async () => {
      root.render(<SavedViewDialog open initialValue={{ status: 'all', quickFilter: 'all', channel: 'all', assignee: 'op-k', unreadOnly: false, favorite: false }}
        operators={[]} operatorsStatus="error" onRetryOperators={vi.fn()} existingNames={[]} saving={false} onSave={vi.fn(async () => ({ success: true as const }))} onClose={vi.fn()} />)
    })
    const picker = await pickerOf('保存する担当者')
    expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    expect(within(picker).getByRole('radio', { name: '未割り当て' })).toBeTruthy()
  })
})
