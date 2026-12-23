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
    tags: () => net.tags(),
    friendFields: async () => ({ success: true as const, data: [] }),
    supportMarks: async () => ({ success: true as const, data: [] }),
    scenarios: async () => ({ success: true as const, data: [] }),
    commonVars: async () => ({ success: true as const, data: [] }),
    templates: async () => ({ success: true as const, data: [] }),
    reminders: async () => ({ success: true as const, data: [] }),
    events: async () => ({ success: true as const, data: [] }),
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
          list: async () => ({ success: true as const, data: [SEED_ACTION] }),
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
  net.updates = []
  net.tags = async () => ({ success: true as const, data: [] })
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

it('畳んだ見出しは、読み込み中・読めなかった時に選んだタグを「名称不明のタグ」と言わない', async () => {
  net.tags = () => new Promise(() => {})
  await renderEditor()
  expect(document.body.textContent).toContain('タグを追加（タグの名前を読み込んでいます）')
  expect(document.body.textContent).not.toContain('名称不明のタグ')
  cleanup()
  net.tags = async () => ({ success: false as const, error: 'offline' })
  await renderEditor()
  expect(document.body.textContent).toContain('タグを追加（タグの名前を読み込めませんでした）')
  expect(document.body.textContent).not.toContain('名称不明のタグ')
})

it('畳んだ見出しは、読み終えて選んだタグが無い時だけ「名称不明のタグ」と言う', async () => {
  net.tags = async () => ({ success: true as const, data: [{ id: 't-other', name: '別のタグ' }] })
  await renderEditor()
  expect(document.body.textContent).toContain('タグを追加「名称不明のタグ」')
})
