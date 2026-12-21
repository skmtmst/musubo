// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: null }) }))
import { ConversionEditDialog, type ConversionEditDialogProps } from './dialogs'
afterEach(cleanup)

it('成果地点の編集の選択欄は作成画面と同じく欄の幅いっぱいに広げ、選んだ言葉を切らない', () => {
  const props: ConversionEditDialogProps = {
    editTarget: { name: '購入' } as ConversionEditDialogProps['editTarget'], setEditTarget: vi.fn(),
    editForm: { name: '購入', sourceType: 'ec_order_confirmed', deduplicationMode: 'every', deduplicationWindowDays: '', valueMode: 'source', fixedValue: '', reversalPolicy: 'source_cancelled', attributionDays: '30', targetUrl: '', sourceConfig: {}, ingestEnabled: true } as unknown as ConversionEditDialogProps['editForm'],
    setEditForm: vi.fn(), editValueModeNotice: null, setEditValueModeNotice: vi.fn(), editSaving: false, editError: '', submitEdit: vi.fn(),
  }
  render(<ConversionEditDialog {...props} />)
  const reversal = screen.getByText('連携元の取消に合わせる', { selector: '[data-select-value]' })
  for (const value of [reversal, screen.getByText('何回でも数える', { selector: '[data-select-value]' }), screen.getByText('連携元の金額を使う', { selector: '[data-select-value]' })]) {
    const root = value.closest('[class*="root"]')
    expect(root?.className).toMatch(/full/)
    expect(root?.className).not.toMatch(/standard/)
  }
})
