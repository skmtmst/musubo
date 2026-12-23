// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'

const options = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))
vi.mock('@/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) } } }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', accounts: [], loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ enabled: () => true }) }))
vi.mock('@/components/auto-replies/inline-action-list', () => ({ useActionOptions: () => options.current }))
import TemplateAssetEditor from './asset'

const base = { fields: [], marks: [], scenarios: [], vars: [], notificationRules: [] }
const field = () => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('button[aria-label^="答えてもらう人"]'))!

beforeEach(() => { options.current = { ...base, tags: [{ id: 'tg-1', name: '常連' }] } })
afterEach(cleanup)

async function pickRegular() {
  const view = render(<TemplateAssetEditor kind="research" visual />)
  await act(async () => { await Promise.resolve() })
  await pickEntity('答えてもらう人', '常連')
  expect(field().textContent).toContain('常連')
  return view
}

it('選んだあと候補をもう一度読んでいる間は、読み込み中と出して選んだタグを外さない', async () => {
  const view = await pickRegular()
  options.current = { ...base, tags: [], targetsLoading: true }
  view.rerender(<TemplateAssetEditor kind="research" visual />)
  expect(field().textContent).toContain('読み込み中')
  expect(field().textContent).not.toContain('選べません')
})

it('選んだあと候補を読み込めなかった時は、タグを読み込めなかったと出す', async () => {
  const view = await pickRegular()
  options.current = { ...base, tags: [], targetsLoading: false, targetsError: '選ぶ候補の一部を読み込めませんでした。' }
  view.rerender(<TemplateAssetEditor kind="research" visual />)
  expect(field().textContent).toContain('タグを読み込めませんでした')
})

it('もう一度読んだ候補に選んだタグが無い時は、タグは今は選べないと出す', async () => {
  const view = await pickRegular()
  options.current = { ...base, tags: [{ id: 'tg-9', name: '新規' }], targetsLoading: false }
  view.rerender(<TemplateAssetEditor kind="research" visual />)
  expect(field().textContent).toContain('タグは今は選べません')
})
