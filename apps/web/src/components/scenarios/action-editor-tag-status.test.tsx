// @vitest-environment happy-dom
/*
 * アクションの「タグ」の欄は、タグの候補を読み込み中・読めなかった時に、選んだタグを「今は選べません」と言わない。
 * 読み終えて選んだタグが無い時だけ、選び直しを求める。
 */
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ActionEditor from './action-editor'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

const net = vi.hoisted(() => ({
  updates: [] as Array<{ scenarioId: string; actionId: string; patch: unknown }>,
  tags: (async () => ({ success: true as const, data: [] as unknown[] })) as () => Promise<unknown>,
  commonVars: (async () => ({ success: true as const, data: [] as unknown[] })) as () => Promise<unknown>,
  events: (async () => ({ success: true as const, data: [] as unknown[] })) as () => Promise<unknown>,
  marks: (async () => ({ success: true as const, data: [] as unknown[] })) as () => Promise<unknown>,
  actions: null as unknown[] | null,
  forgotten: [] as string[],
}))

const SEED_ACTION = {
  id: 'a1',
  hook: 'scenario_completed',
  stepId: null,
  choiceIndex: null,
  actionType: 'tag',
  config: { op: 'add', tagIds: ['t-saved'] },
  condition: null,
  repeatOnRefire: true,
  sortOrder: 0,
}

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [] }),
}))

vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready' as const, features: {}, enabled: () => true }),
}))

vi.mock('./scenario-reference-data', () => ({
  scenarioReferenceData: {
    forgetLookups: (accountId: string) => net.forgotten.push(accountId),
    tags: () => net.tags(),
    friendFields: async () => ({ success: true as const, data: [] }),
    supportMarks: () => net.marks(),
    scenarios: async () => ({ success: true as const, data: [] }),
    commonVars: () => net.commonVars(),
    templates: async () => ({ success: true as const, data: [] }),
    reminders: async () => ({ success: true as const, data: [] }),
    events: () => net.events(),
  },
}))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      scenarios: {
        list: async () => ({ success: true as const, data: [] }),
        actions: {
          list: async () => ({ success: true as const, data: net.actions ?? [SEED_ACTION] }),
          update: async (scenarioId: string, actionId: string, patch: unknown) => {
            net.updates.push({ scenarioId, actionId, patch })
            return { success: true as const, data: {} }
          },
        },
        getDraft: async () => ({ success: true as const, data: null }),
        saveDraft: async () => ({ success: true as const, data: { version: 1 } }),
      },
      tags: { list: async () => ({ success: true as const, data: [] }) },
      friendFields: { list: async () => ({ success: true as const, data: [] }) },
      supportMarks: { list: async () => ({ success: true as const, data: [] }) },
      segments: { count: async () => ({ success: true as const, data: { count: 0 } }) },
    },
  }
})

afterEach(() => {
  cleanup()
  net.forgotten = []
  net.updates = []
  net.tags = async () => ({ success: true as const, data: [] })
  net.commonVars = async () => ({ success: true as const, data: [] })
  net.events = async () => ({ success: true as const, data: [] })
  net.marks = async () => ({ success: true as const, data: [] })
  net.actions = null
})

async function renderEditor() {
  await act(async () => {
    render(<ActionEditor scenarioId="sc-1" hook="scenario_completed" title="テストのあと" onClose={() => {}} />)
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  const toggle = screen.getAllByRole('button').find((button) => button.getAttribute('aria-expanded') === 'false' && /タグ/.test(button.textContent ?? ''))
  expect(toggle).toBeTruthy()
  await act(async () => { fireEvent.click(toggle!) })
}

const tagField = () => { const text = document.body.textContent ?? ''; const start = text.indexOf('タグの操作'); return start < 0 ? '' : text.slice(start, text.indexOf('発動2回目以降も実行する', start)) }

it('読み込み中は、選んだタグを「今は選べません」と言わない', async () => {
  net.tags = () => new Promise(() => {})
  await renderEditor()
  expect(tagField()).toContain('読み込み中')
  expect(tagField()).not.toMatch(/今は選べません|現在は選べません|選択済みのタグ/)
})

it('読めなかった時は、タグを読み込めなかったと出す', async () => {
  net.tags = async () => ({ success: false as const, error: 'offline' })
  await renderEditor()
  expect(tagField()).toContain('タグを読み込めませんでした')
  expect(tagField()).not.toMatch(/今は選べません|現在は選べません|選択済みのタグ/)
})

it('読み終えて選んだタグが無い時だけ、選び直しを求める', async () => {
  net.tags = async () => ({ success: true as const, data: [{ id: 't-other', name: '別のタグ' }] })
  await renderEditor()
  expect(tagField()).toContain('タグは今は選べません')
})

it('畳んだ見出しは、読み込み中・読めなかった時に選んだタグを見つからないと言わない', async () => {
  net.tags = () => new Promise(() => {})
  await renderEditor()
  expect(document.body.textContent).toContain('タグを追加（タグの名前を読み込んでいます）')
  expect(document.body.textContent).not.toContain('選んだタグが見つかりません')
  cleanup()
  net.tags = async () => ({ success: false as const, error: 'offline' })
  await renderEditor()
  expect(document.body.textContent).toContain('タグを追加（タグの名前を読み込めませんでした）')
  expect(document.body.textContent).not.toContain('選んだタグが見つかりません')
})

it('畳んだ見出しは、読み終えて選んだタグが無い時だけ見つからないと言う', async () => {
  net.tags = async () => ({ success: true as const, data: [{ id: 't-other', name: '別のタグ' }] })
  await renderEditor()
  expect(document.body.textContent).toContain('タグを追加（選んだタグが見つかりません）')
})

it('機能を使っていない種類があっても、読めたタグは名前で言う', async () => {
  net.tags = async () => ({ success: true as const, data: [{ id: 't-saved', name: 'VIP顧客' }] })
  net.commonVars = async () => ({ success: false as const, error: 'feature_disabled' })
  await renderEditor()
  expect(screen.getAllByRole('button', { name: 'タグを追加「VIP顧客」' }).length).toBeGreaterThan(0)
  expect(document.body.textContent).not.toContain('候補を読み込めませんでした')
})

it('ほかの種類が読めなくても、読めたタグは名前で言い、読めなかったことは知らせる', async () => {
  net.tags = async () => ({ success: true as const, data: [{ id: 't-saved', name: 'VIP顧客' }] })
  net.events = async () => ({ success: false as const, error: 'offline' })
  await renderEditor()
  expect(screen.getAllByRole('button', { name: 'タグを追加「VIP顧客」' }).length).toBeGreaterThan(0)
  expect(document.body.textContent).toContain('候補を読み込めませんでした。もう一度お試しください。')
})

it('保管中の対応マークを選んだ処理は、保管中と添えて名前で言う', async () => {
  net.actions = [{ ...SEED_ACTION, actionType: 'support_mark', config: { markId: 'm-old' } }]
  net.marks = async () => ({ success: true as const, data: [{ id: 'm-old', name: '要折り返し', archivedAt: '2026-11-01T00:00:00Z' }] })
  await act(async () => {
    render(<ActionEditor scenarioId="sc-1" hook="scenario_completed" title="テストのあと" onClose={() => {}} />)
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(screen.getAllByRole('button', { name: '対応マークを「要折り返し（保管中）」に変更' }).length).toBeGreaterThan(0)
})


it('イベントの取得待ちでも読み込めたタグで処理を足せる', async () => {
  net.tags = async () => ({ success: true as const, data: [{ id: 't-saved', name: 'VIP顧客' }] })
  net.events = () => new Promise(() => {})
  await renderEditor()
  expect(screen.getByRole('button', { name: 'タグを追加「VIP顧客」' })).toBeTruthy()
  expect((screen.getByRole('button', { name: '行うことを足す' }) as HTMLButtonElement).disabled).toBe(false)
})

async function openAddMenu() {
  const add = screen.getByRole('button', { name: '行うことを足す' }) as HTMLButtonElement
  expect(add.disabled).toBe(false)
  await act(async () => { fireEvent.click(add) })
  const item = (label: string) => screen.getAllByRole('menuitem').find((row) => row.textContent?.includes(label)) as HTMLButtonElement
  return item
}

it('タグの候補が読み込み中なら、タグの処理だけ理由つきで足せず、ほかの処理は足せる', async () => {
  net.tags = () => new Promise(() => {})
  await renderEditor()
  const item = await openAddMenu()
  expect(item('タグ操作').getAttribute('aria-disabled') === 'true' || item('タグ操作').disabled).toBe(true)
  expect(item('タグ操作').getAttribute('aria-description')).toBe('タグの候補を読み込み中です')
  expect(item('イベント予約操作').getAttribute('aria-disabled') === 'true' || item('イベント予約操作').disabled).toBe(false)
  expect(item('テキスト送信').getAttribute('aria-disabled') === 'true' || item('テキスト送信').disabled).toBe(false)
})

it('イベントの候補を読めなかった時は、イベントの処理だけ読み直しを促す理由つきで足せない', async () => {
  net.events = async () => ({ success: false as const, error: 'offline' })
  await renderEditor()
  const item = await openAddMenu()
  expect(item('イベント予約操作').getAttribute('aria-description')).toBe('イベントの候補を読み込めませんでした。もう一度読み込んでから選んでください')
  expect(item('タグ操作').getAttribute('aria-disabled') === 'true' || item('タグ操作').disabled).toBe(false)
  expect(screen.getByRole('button', { name: 'もう一度試す' })).toBeTruthy()
})

it('対応マークを足す時の候補に、保管中のマークは出さない', async () => {
  net.marks = async () => ({ success: true as const, data: [{ id: 'm-live', name: '要連絡' }, { id: 'm-old', name: '要折り返し', archivedAt: '2026-11-01T00:00:00Z' }] })
  await renderEditor()
  const item = await openAddMenu()
  await act(async () => { fireEvent.click(item('対応マーク操作')) })
  const dialog = screen.getByRole('dialog', { name: /対応マークを選ぶ/ })
  expect(dialog.textContent).toContain('要連絡')
  expect(dialog.textContent).not.toContain('要折り返し')
})


it('保存済みタグの取得に失敗しても書き換えずに読み直すと名前へ戻る', async () => {
  net.tags = async () => { throw new Error('接続失敗') }
  await renderEditor()
  expect(tagField()).toContain('タグを読み込めませんでした')
  expect(net.updates).toEqual([])
  net.tags = async () => ({ success: true as const, data: [{ id: 't-saved', name: 'VIP顧客' }] })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'もう一度試す' })) })
  expect(screen.getByRole('button', {name:'タグを追加「VIP顧客」'})).toBeTruthy()
  expect(net.forgotten).toEqual(['acc-1'])
  expect(net.updates).toEqual([])
})

it('タグの返事に一覧が無い時は、読み込み中のまま止まらず読み込めなかったと出す', async () => {
  net.tags = async () => ({ success: true as const, data: null as unknown as unknown[] })
  await renderEditor()
  expect(tagField()).toContain('タグを読み込めませんでした')
  expect(screen.getByRole('button', { name: 'もう一度試す' })).toBeTruthy()
})
