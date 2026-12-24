// @vitest-environment happy-dom
/*
 * テンプレート詳細での参照中削除ブロックと、共通確認窓（ブラウザ標準confirm不使用）を実描画で確かめる。
 * 一覧での参照中ブロックと未使用削除は v8/templates/list.test.tsx が実描画で確かめる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  get: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    templates: {
      get: fx.get,
      delete: fx.remove,
      versions: async () => ({ success: true, data: [] }),
      list: async () => ({ success: true, data: [] }),
    },
    folders: { list: async () => ({ success: true, data: [] }) },
  },
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts: [], loading: false }),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('id=tpl-1'),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}))

import TemplateDeleteDialog from '@/v8/templates/delete-dialog'
import TemplateDetail from '@/v8/template-detail/detail'

const usedTemplate = {
  id: 'tpl-1',
  name: '予約前日の案内',
  category: 'general',
  messageType: 'text',
  messageContent: '明日のご予約です',
  folderId: null,
  question: null,
  questionStatus: 'draft',
  usedBy: {
    autoReplies: [],
    automations: [],
    scenarioSteps: [{ scenarioId: 'sc-1', scenarioName: '新規登録フォロー', stepId: 'st-1', stepOrder: 1, templateVersion: null }],
    reminderSteps: [{ reminderId: 'rm-1', reminderName: '前日リマインダ', stepId: 'rs-1', stepNumber: 1, templateVersion: null }],
    richMenuAreas: [{ richMenuId: 'rmenu-1', richMenuName: '通常メニュー', areaIndex: 0 }],
    trackedLinks: [{ linkId: 'lnk-1', linkName: '春の店頭QR', refCode: 'spring' }],
    broadcasts: [],
  },
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-10T00:00:00Z',
  hasDraft: false,
  publishedVersion: 1,
  publishedAt: '2026-09-10T00:00:00Z',
  draftRevision: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.get.mockResolvedValue({ success: true, data: usedTemplate })
  fx.remove.mockResolvedValue({ success: true, data: null })
})

afterEach(cleanup)

describe('テンプレート一覧・詳細のV8削除動作', () => {
  it('参照中のテンプレートは強制削除せず、使用先の確認と差し替え案内を出す', async () => {
    const confirmSpy = vi.fn()
    vi.stubGlobal('confirm', confirmSpy)
    try {
      render(React.createElement(TemplateDetail))
      await screen.findByRole('heading', { name: '使っている所' })
      fireEvent.click(screen.getByRole('button', { name: 'そのほかの操作' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))

      const blocked = await screen.findByRole('dialog')
      expect(blocked.textContent).toContain('「予約前日の案内」はまだ削除できません')
      expect(blocked.textContent).toContain('4 か所で使われています')
      expect(blocked.textContent).toContain('先に別のテンプレートへ差し替えてください。')
      expect(blocked.textContent).not.toContain('削除すると参照がクリアされます')
      expect(blocked.textContent).not.toContain('削除すると、その箇所の本文が空になります')
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(fx.remove).not.toHaveBeenCalled()
      expect(confirmSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('V8の削除確認を共通ダイアログで表示し、ブラウザ標準確認を使わない', () => {
    const remove = vi.fn()
    const cancel = vi.fn()
    const nativeConfirm = vi.fn()
    vi.stubGlobal('confirm', nativeConfirm)
    try {
      render(
        React.createElement(TemplateDeleteDialog, {
          open: true,
          title: '「案内の文」を削除しますか？',
          onConfirm: remove,
          onCancel: cancel,
        }),
      )
      expect(screen.getByRole('alertdialog').textContent).toContain('案内の文')
      expect(screen.getByRole('alert').textContent).toContain('削除は元に戻せません')
      expect(remove).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
      expect(cancel).toHaveBeenCalledOnce()
      expect(remove).not.toHaveBeenCalled()
      expect(nativeConfirm).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
