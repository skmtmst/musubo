// @vitest-environment happy-dom
import React, { act } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ActionEditor from './action-editor'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

const { ref, ok } = vi.hoisted(() => ({ ref: { marks: vi.fn() }, ok: async () => ({ success: true as const, data: [] }) }))

vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [] }) }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ status: 'ready' as const, features: {}, enabled: () => true }) }))
vi.mock('./scenario-reference-data', () => ({
  scenarioReferenceData: { forgetLookups: () => {}, tags: ok, friendFields: ok, supportMarks: ref.marks, scenarios: ok, commonVars: ok, templates: ok, reminders: ok, events: ok },
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      scenarios: {
        list: ok,
        actions: { list: async () => ({ success: true as const, data: [{ id: 'a1', hook: 'scenario_completed', stepId: null, choiceIndex: null, actionType: 'support_mark', config: { markId: 'mk-1' }, condition: null, repeatOnRefire: true, sortOrder: 0 }] }) },
        getDraft: async () => ({ success: true as const, data: null }),
        saveDraft: async () => ({ success: true as const, data: { version: 1 } }),
      },
      segments: { count: async () => ({ success: true as const, data: { count: 0 } }) },
    },
  }
})

afterEach(cleanup)

async function show() {
  await act(async () => { render(<ActionEditor scenarioId="sc-1" hook="scenario_completed" title="テストのあと" onClose={() => {}} />) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  const toggle = document.querySelector<HTMLButtonElement>('button[data-action-name][aria-expanded="false"]')
  if (!toggle) throw new Error('row toggle not found')
  await act(async () => { fireEvent.click(toggle) })
}
const markField = () => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('[aria-label="対応マーク"]') || el.textContent?.includes('対応マーク'))

it('候補を読み込めなかった時は、選んである対応マークを赤くせず、読み込めなかったと出す', async () => {
  ref.marks.mockResolvedValue({ success: false as const, error: 'network' })
  await show()
  const field = markField()
  expect(field?.textContent).toContain('対応マークを読み込めませんでした')
  expect(field?.querySelector('[aria-invalid="true"]')).toBeNull()
})

it('候補を読み込んで見つからない時は、選び直しを求める', async () => {
  ref.marks.mockResolvedValue({ success: true as const, data: [] })
  await show()
  expect(markField()?.textContent).toContain('対応マークは今は選べません')
})

it('候補を読み込めなかった後も［行うことを足す］は押せて、［もう一度試す］で読み直せる', async () => {
  ref.marks.mockReset()
  ref.marks.mockResolvedValueOnce({ success: false as const, error: 'network' }).mockResolvedValue({ success: true as const, data: [{ id: 'mk-1', name: '要電話' }] })
  await show()
  const add = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('行うことを足す'))
  expect(add).toBeTruthy()
  expect(add!.disabled).toBe(false)
  expect(add!.getAttribute('aria-disabled')).not.toBe('true')
  const retry = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'もう一度試す')
  expect(retry).toBeTruthy()
  // 読み直すボタンは状態の段に置き、下の失敗のお知らせとは別の段にする。
  const state = retry!.closest('[data-action-editor-state]')
  expect(state).toBeTruthy()
  expect(state!.nextElementSibling?.querySelector('[role="alert"]')).toBeTruthy()
  await act(async () => { fireEvent.click(retry!) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(ref.marks).toHaveBeenCalledTimes(2)
  expect(markField()?.textContent).toContain('要電話')
})
