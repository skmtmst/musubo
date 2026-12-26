// @vitest-environment happy-dom
/*
 * 詳細条件の「会員ランク」は、保存した段を残したまま、候補の読み込み中・失敗を断定せずに出す。
 * 失敗のときは「もう一度読み込む」で読み直せる。読み終えて本当に無い段だけを「今は選べません」と出す。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ program: vi.fn(), list: vi.fn() }))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api/helpers/gap3', async original => ({
  ...await original<typeof import('@/lib/api/helpers/gap3')>(),
  memberRanksApi: { program: fx.program },
}))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, friends: { ...actual.api.friends, list: fx.list } } }
})

import AdvancedSearchDialog from './advanced-search-dialog'

function openWithTier(tierId: string) {
  render(
    <AdvancedSearchDialog
      open
      accountId="account-a"
      tags={[]}
      fieldNames={[]}
      marks={[]}
      scenarios={[]}
      onClose={() => {}}
      onApply={() => {}}
      applied={{ params: {}, summary: [], editorState: { blocks: [{ kind: 'member_tier', tierId }], any: [], extraAll: [], visibility: 'visible' } }}
      initialSort="recent"
      initialLimit={20}
      features={{ savedSearch: false, marks: false, fields: false }}
    />,
  )
  return screen.getByRole('dialog')
}

const field = (dialog: HTMLElement) => ({ textContent: dialog.textContent })

beforeEach(() => {
  fx.program.mockReset()
  fx.list.mockReset().mockResolvedValue({ success: true, data: { items: [], total: 0 } })
})
afterEach(() => cleanup())

describe('詳細条件の会員ランクの読み込みの状態', () => {
  it('読み込み中は保存した段を「今は選べません」と言わない', async () => {
    fx.program.mockReturnValue(new Promise(() => {}))
    const dialog = openWithTier('tier-gold')
    await waitFor(() => expect(field(dialog).textContent).toContain('読み込み中'))
    expect(dialog.textContent).not.toContain('今は選べません')
  })

  it('失敗は失敗と出し、窓の「もう一度読み込む」で読み直して段の名前が戻る', async () => {
    fx.program.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const dialog = openWithTier('tier-gold')
    await waitFor(() => expect(field(dialog).textContent).toContain('会員ランクを読み込めませんでした'))
    expect(dialog.textContent).not.toContain('今は選べません')
    fx.program.mockResolvedValue({ success: true, data: { tiers: [{ id: 'tier-gold', name: 'ゴールド' }] } })
    fireEvent.click(within(dialog).getByRole('button', { name: '会員ランク' }))
    const picker = await screen.findByRole('dialog', { name: /会員ランク/ })
    fireEvent.click(within(picker).getByRole('button', { name: 'もう一度読み込む' }))
    await waitFor(() => expect(fx.program).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(within(picker).getByRole('radio', { name: 'ゴールドの人' })).toBeTruthy())
  })

  it('読み終えて無い段だけを「今は選べません」と出す', async () => {
    fx.program.mockResolvedValue({ success: true, data: { tiers: [{ id: 'tier-silver', name: 'シルバー' }] } })
    const dialog = openWithTier('tier-gold')
    await waitFor(() => expect(field(dialog).textContent).toContain('会員ランクは今は選べません'))
  })
})
