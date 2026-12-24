// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const net = vi.hoisted(() => ({ me: vi.fn(), listPage: vi.fn(), get: vi.fn() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('./scenario-reference-data', () => ({ scenarioReferenceData: { scenario: net.me } }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, scenarios: { ...actual.api.scenarios, listPage: net.listPage, get: net.get }, folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) } } }
})
import { OnCompleteDialog } from './scenario-dialogs'
afterEach(cleanup)
beforeEach(() => {
  net.me.mockReset().mockResolvedValue({ success: true, data: { id: 'sc-1', lineAccountId: 'acc-1' } })
  net.listPage.mockReset()
  net.get.mockReset()
})
const show = () => render(<OnCompleteDialog scenarioId="sc-1" mode="move" targetScenarioId="sc-next" onSave={async () => null} onClose={() => {}} onOpenActions={() => {}} actionCount={0} />)
const button = () => document.getElementById('on-complete-move-target') as HTMLButtonElement
const field = () => button().closest('[data-entity-picker-field]') as HTMLElement

it('保存した移動先は、候補を読み込み中なら赤くせず読み込み中と出す', async () => {
  net.listPage.mockReturnValue(new Promise(() => {}))
  show()
  await act(async () => {})
  expect(field().textContent).toContain('読み込み中')
  expect(button().getAttribute('aria-invalid')).toBeNull()
})

it('保存した移動先が候補に無い時は、名前を出して値を残す', async () => {
  net.listPage.mockResolvedValue({ success: true, data: { items: [{ id: 'sc-other', name: '別のシナリオ' }], total: 1 } })
  net.get.mockResolvedValue({ success: true, data: { id: 'sc-next', name: '秋のフォロー' } })
  show()
  await waitFor(() => expect(field().textContent).toContain('秋のフォロー'))
  expect(document.body.textContent).toContain('保存されている移動先はこのアカウントの候補にありません')
})
