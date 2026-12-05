// @vitest-environment happy-dom
/*
 * V8 シナリオ配信の一覧（閲覧のみ・狭幅のフォルダ折りたたみ）と
 * 作る画面の狭幅レイアウトを実描画で確かめる。
 * 編集の競合帯（kz2B6）と比べる・読み直しは v8/scenario-detail/detail.test.tsx が実描画で確かめる。
 */
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIRST_CSS = readFileSync(join(HERE, '../../v8/scenario-first-step/first-step.module.css'), 'utf8')

const fx = vi.hoisted(() => ({
  role: 'owner' as string,
  narrow: false,
  listPage: vi.fn(),
}))

vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => fx.narrow }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '本店' }], loading: false }) }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
  useSearchParams: () => new URLSearchParams('id=s-1'),
}))
vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => undefined, usePageCrumbs: () => undefined }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => fx.role, useStaffIdentity: () => ({ id: 'staff-one' }) }
})
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const api = (actual as unknown as { api: Record<string, object> }).api
  return {
    ...actual,
    api: {
      ...api,
      scenarios: {
        ...api.scenarios,
        listPage: fx.listPage,
        get: () => Promise.resolve({
          success: true,
          data: {
            id: 's-1', name: '新規登録フォロー', description: null, triggerType: 'friend_add',
            triggerTagId: null, isActive: false, deliveryMode: 'elapsed', allowConcurrent: true,
            displayOrder: 0, folderId: null, lineAccountId: 'account-a',
            createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
            steps: [],
          },
        }),
      },
      templates: { ...api.templates, list: () => Promise.resolve({ success: true, data: [] }) },
      tags: { ...api.tags, list: () => Promise.resolve({ success: true, data: [] }) },
      friendFields: { ...api.friendFields, list: () => Promise.resolve({ success: true, data: [] }) },
      commonVars: { ...api.commonVars, list: () => Promise.resolve({ success: true, data: [] }) },
      folders: {
        ...api.folders,
        list: () => Promise.resolve({
          success: true,
          data: [{ id: 'sf-1', kind: 'scenario', name: '初回案内', parentId: null, displayOrder: 0, itemCount: 1, color: '#2f6fde' }],
          unfiledCount: 0,
        }),
      },
      listStats: { get: () => Promise.resolve({ success: false }) },
    },
  }
})

import ScenariosListV8 from '@/v8/scenarios/list'
import ScenarioFirstStepV8 from '@/v8/scenario-first-step/first-step'

beforeEach(() => {
  forgetStaffIdentity()
  forgetSessionSnapshot()
  fx.role = 'owner'
  fx.narrow = false
  rememberStaffIdentity({ id: 'scenario-owner', role: 'owner', permissionKeys: [] } as unknown as StaffMember)
  fx.listPage.mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 's-1', name: '新規登録フォロー', contentRevision: 1, description: null, triggerType: 'friend_add',
        triggerTagId: null, isActive: true, deliveryMode: 'relative', allowConcurrent: true, displayOrder: 0,
        folderId: null, lineAccountId: 'account-a', subscriberCount: 10, completedCount: 2, stepCount: 1,
        createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
      }],
      total: 1,
      limit: 20,
      sort: [],
    },
  })
})

afterEach(() => {
  forgetStaffIdentity()
  forgetSessionSnapshot()
  cleanup()
  vi.clearAllMocks()
})

describe('シナリオ配信の一覧と狭幅表示', () => {
  it('一覧の閲覧のみは板ID X0QrW0 を付け、編集可能なら axFrW を付ける', async () => {
    const view = render(React.createElement(ScenariosListV8))
    await screen.findByText('新規登録フォロー')
    expect(document.querySelector('[data-design-node="axFrW"]')).not.toBeNull()
    view.unmount()

    fx.role = 'viewer'
    rememberStaffIdentity({ id: 'scenario-viewer', role: 'viewer', permissionKeys: [] } as unknown as StaffMember)
    render(React.createElement(ScenariosListV8))
    await screen.findByText('新規登録フォロー')
    expect(document.querySelector('[data-design-node="X0QrW0"]')).not.toBeNull()
  })

  it('狭い板では板ID wjfLe になり、フォルダの選ぶ欄を道具の段へ畳む', async () => {
    fx.narrow = true
    render(React.createElement(ScenariosListV8))
    await screen.findByText('新規登録フォロー')
    expect(document.querySelector('[data-design-node="wjfLe"]')).not.toBeNull()
    const toolbar = document.querySelector('[data-template-region="toolbar"]')
    expect(toolbar?.querySelector('[aria-label="フォルダ"]')).not.toBeNull()
  })

  it('作る2の狭い板（1152）は板ID U5rxyH の作成の型で描かれ、狭い幅のCSS条件で右の欄を畳む・下へ移す', async () => {
    fx.narrow = true
    render(React.createElement(ScenarioFirstStepV8))
    await screen.findByRole('heading', { name: '1通目を設定' })
    const board = document.querySelector('[data-design-node="U5rxyH"]')
    expect(board).not.toBeNull()
    expect(board?.getAttribute('data-page-template')).toBe('create')
    const preview = board?.querySelector('[data-template-region="preview"]')
    expect(preview?.getAttribute('data-preview-narrow')).toBe('hidden')

    await act(async () => {
      screen.getByRole('button', { name: 'LINEの見え方を確認' }).click()
    })
    const previewDialog = screen.getByRole('dialog', { name: 'LINEの見え方' })
    expect(previewDialog.textContent).toContain('1通目の内容を入れると、ここに届く形が出ます')

    // happy-domでは@containerの幅閾値による実際のレイアウト変化を計測できないため、画面CSSの@container条件のみ残し、
    // 実画面のコンテナ幅・画面幅切替（1100/1099の右欄折りたたみ・種類折り返し、1024/1023のsplit・dashboardRow縦積み）は
    // scripts/visual-qa/scenario-narrow-container.mjs（narrow-preview.test.mjs経由）の実ブラウザで検証する。
    expect(FIRST_CSS).toContain('@container v8-page (max-width: 1099px)')
  })
})
