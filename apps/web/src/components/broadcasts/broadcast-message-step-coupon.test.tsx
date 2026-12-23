// @vitest-environment happy-dom
import React, { useRef, useState } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BroadcastBubble, BroadcastMessageAsset } from '@/lib/api'
import { useFormErrors } from '@/lib/use-form-errors'

const list = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, list }, folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) } } }
})
import { BroadcastMessageStep } from './broadcast-message-step'
afterEach(cleanup)
beforeEach(() => { list.mockReset().mockResolvedValue({ success: true, data: [{ id: 'c-1', name: '春のクーポン', kind: 'coupon', lineAccountId: 'acc-1', payload: {}, createdAt: '', updatedAt: '', status: 'draft' }] }) })

function Host({ assets, status }: { assets: BroadcastMessageAsset[]; status: 'loading' | 'ready' | 'error' }) {
  const fields = useFormErrors()
  const accountRef = useRef<string | null>('acc-1')
  const [bubbles, setBubbles] = useState<BroadcastBubble[]>([{ type: 'coupon', content: { assetId: 'c-1', assetName: '春のクーポン' } } as BroadcastBubble])
  const noop = () => {}
  return <BroadcastMessageStep ab={{ tab: 'A', b: null, hasB: false } as never} assets={assets} assetsStatus={status} bubbles={bubbles} composerBusy={false} fields={fields}
    moveBubble={noop} selectedAccountId="acc-1" selectedAccountIdRef={accountRef} setBubbles={setBubbles} setComposerBusy={noop} setComposerTemplateIndex={noop}
    setComposerTemplateKind={noop} setInlineComposer={noop} setShowTemplatePicker={noop} setTemplateSaveCreatedId={noop} setTemplateSaveError={noop}
    setTemplateSaveIndex={noop} setTemplateSaveName={noop} targetMode="all" title="配信" updateBubble={noop} />
}

it('配れるクーポンが0件でも、読み込みが終われば選んでいたクーポンの名前と未公開の理由を出す', async () => {
  render(<Host assets={[]} status="ready" />)
  await waitFor(() => expect(document.body.textContent).toContain('公開されていません'))
  expect(document.body.textContent).toContain('春のクーポン')
  expect(document.body.textContent).not.toContain('読み込み中')
})

it('読み込み中は読み込み中と出し、選べない扱いにしない', () => {
  render(<Host assets={[]} status="loading" />)
  expect(document.body.textContent).toContain('読み込み中')
  expect(document.body.textContent).not.toContain('選び直してください')
})
