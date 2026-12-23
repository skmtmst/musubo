// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: null }) }))
import { ConversionDetailDialog, ConversionEditDialog, type ConversionEditDialogProps } from './dialogs'
afterEach(cleanup)
it('成果地点の保存中は×・キャンセル・Escで編集を消さない', () => {
  const close = vi.fn()
  const props: ConversionEditDialogProps = {
    editTarget: { name: '購入' } as ConversionEditDialogProps['editTarget'], setEditTarget: close,
    editForm: { name: '購入', sourceType: 'ec_order_confirmed', deduplicationMode: 'every', deduplicationWindowDays: '', valueMode: 'source', fixedValue: '', reversalPolicy: 'source_cancelled', attributionDays: '30', targetUrl: '', sourceConfig: {}, ingestEnabled: true } as unknown as ConversionEditDialogProps['editForm'],
    setEditForm: vi.fn(), editValueModeNotice: null, setEditValueModeNotice: vi.fn(), editSaving: false, editError: '', submitEdit: vi.fn(),
  }
  const view = render(<ConversionEditDialog {...props} />)
  view.rerender(<ConversionEditDialog {...props} editSaving />)
  fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(close).not.toHaveBeenCalled()
})

it('詳細窓の鍵発行・受け口切替中はボタンに回る印を出して閉じる操作を止める', () => {
  const close = vi.fn()
  const target = {
    id: 'cp-1', name: '購入', status: 'active', state: 'active', stateReason: null,
    measureMethod: 'webhook', sourceType: 'ec_order_confirmed', targetUrl: null,
    valueMode: 'fixed', value: 5000, attributionDays: 90, deduplicationMode: 'every',
    deduplicationWindowDays: null, reversalPolicy: 'manual', sourceConfig: {},
    usageCount: 0, usageNames: [], metrics: { netCount: 1, reversedCount: 0, reversedValue: 0 },
    ingest: { configured: true, disabledAt: null },
  } as unknown as React.ComponentProps<typeof ConversionDetailDialog>['detailTarget']
  const baseProps: React.ComponentProps<typeof ConversionDetailDialog> = {
    detailTarget: target, setDetailTarget: close, publishing: false,
    publishDraft: vi.fn(), openEdit: vi.fn(), openStop: vi.fn(),
    issueIngest: vi.fn(), toggleIngest: vi.fn(),
    ingestBusy: 'issue', ingestError: '', issuedSecret: '',
    ingestEvents: [], definitionEvents: [], eventsFailed: false,
    canReverse: true, openReversal: vi.fn(),
  }
  const view = render(<ConversionDetailDialog {...baseProps} />)
  const issuing = screen.getByRole('button', { name: '発行しています…' })
  expect(issuing.getAttribute('aria-busy')).toBe('true')
  expect(issuing.querySelector('svg')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(close).not.toHaveBeenCalled()

  view.rerender(<ConversionDetailDialog {...baseProps} ingestBusy="toggle" />)
  const toggling = screen.getByRole('button', { name: '止めています…' })
  expect(toggling.getAttribute('aria-busy')).toBe('true')
  expect(toggling.querySelector('svg')).not.toBeNull()
})
