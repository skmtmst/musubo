// @vitest-environment happy-dom
/*
 * 友だち一覧の絞り込み（タグ・担当・シナリオ）は、URL で選んだ値を、候補の読み込み中・失敗の時に
 * 「今は選べません」と言わない。読めなかった時は窓の「もう一度読み込む」で読み直せる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => '/friends' }))
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'A', loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn() }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ enabled: () => false }) }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
const net = vi.hoisted(() => ({ tags: vi.fn(), operators: vi.fn(), scenarios: vi.fn() }))
vi.mock('@/lib/operators-cache', () => ({ loadOperators: (...args: unknown[]) => net.operators(...args) }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: { list: async () => ({ success: true, data: { items: [], total: 0 } }) },
      friendStats: { get: async () => ({ success: false }) },
      tags: { list: (...args: unknown[]) => net.tags(...args) },
      scenarios: { list: (...args: unknown[]) => net.scenarios(...args) },
    },
  }
})

import List from './list'

beforeEach(() => {
  net.tags.mockReset().mockResolvedValue({ success: true, data: [{ id: 't1', name: 'VIP' }] })
  net.operators.mockReset().mockResolvedValue({ success: true, data: [{ id: 'u1', name: 'Kenta' }] })
  net.scenarios.mockReset().mockResolvedValue({ success: true, data: [{ id: 's1', name: 'あいさつ' }] })
})
afterEach(() => { cleanup(); sessionStorage.clear(); window.history.replaceState(null, '', '/friends') })

const valueOf = (buttonName: string) => (screen.getByRole('button', { name: buttonName }).closest('[data-entity-picker-field]') as HTMLElement | null)?.textContent ?? ''

test('タグを読めない時は失敗と出し、窓の「もう一度読み込む」で読み直すと名前に戻る', async () => {
  window.history.replaceState(null, '', '/friends?tag=t1')
  net.tags.mockReset().mockResolvedValueOnce({ success: false, error: 'offline' }).mockResolvedValue({ success: true, data: [{ id: 't1', name: 'VIP' }] })
  render(<List />)
  await waitFor(() => expect(valueOf('タグで絞り込む')).toContain('タグを読み込めませんでした'))
  expect(valueOf('タグで絞り込む')).not.toMatch(/今は選べません|現在は選べません/)
  fireEvent.click(screen.getByRole('button', { name: 'タグで絞り込む' }))
  const dialogs = await screen.findAllByRole('dialog')
  fireEvent.click(within(dialogs[dialogs.length - 1]).getByRole('button', { name: 'もう一度読み込む' }))
  await waitFor(() => expect(valueOf('タグで絞り込む')).toContain('VIP'))
})

test('担当・シナリオは、読み込み中に選んだ値を「今は選べません」と言わない', async () => {
  window.history.replaceState(null, '', '/friends?operatorId=u1&scenarioId=s1')
  net.operators.mockReset().mockReturnValue(new Promise(() => {}))
  net.scenarios.mockReset().mockReturnValue(new Promise(() => {}))
  render(<List />)
  fireEvent.click(screen.getByRole('button', { name: /^絞り込み(?:\s|$)/ }))
  await waitFor(() => expect(valueOf('担当で絞り込む')).toContain('読み込み中'))
  expect(valueOf('シナリオで絞り込む')).toContain('読み込み中')
  expect(document.body.textContent).not.toMatch(/今は選べません|現在は選べません/)
})

test('担当を読めない時は担当だけ失敗と出し、読めたシナリオは名前で出す', async () => {
  window.history.replaceState(null, '', '/friends?operatorId=u1&scenarioId=s1')
  net.operators.mockReset().mockRejectedValue(new TypeError('Failed to fetch'))
  render(<List />)
  fireEvent.click(screen.getByRole('button', { name: /^絞り込み(?:\s|$)/ }))
  await waitFor(() => expect(valueOf('担当で絞り込む')).toContain('担当者を読み込めませんでした'))
  await waitFor(() => expect(valueOf('シナリオで絞り込む')).toContain('あいさつ'))
})

test('読み終えて選んだタグが無い時だけ、選び直しを求める', async () => {
  window.history.replaceState(null, '', '/friends?tag=t-gone')
  render(<List />)
  await waitFor(() => expect(valueOf('タグで絞り込む')).toContain('タグは今は選べません'))
})

test('タグを読めない時も、窓に失敗を出したまま「すべて」を選べる', async () => {
  net.tags.mockReset().mockRejectedValue(new TypeError('Failed to fetch'))
  render(<List />)
  await waitFor(() => expect(net.tags).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: 'タグで絞り込む' }))
  const picker = (await screen.findAllByRole('dialog')).at(-1)!
  expect(await within(picker).findByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  expect(within(picker).getByRole('radio', { name: /すべて/ })).toBeTruthy()
})
