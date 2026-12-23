// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BroadcastMessageAsset } from '@/lib/api'

const list = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, list }, folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) } } }
})
import { DeliverableAssetSelect } from './deliverable-asset-select'
afterEach(cleanup)
beforeEach(() => { list.mockReset().mockResolvedValue({ success: true, data: [] }) })

const coupon = (id: string, name: string, extra: Partial<BroadcastMessageAsset> = {}): BroadcastMessageAsset => ({ id, name, kind: 'coupon', lineAccountId: 'acc-1', payload: {}, createdAt: '', updatedAt: '', status: 'published', ...extra })
const base = { entityKind: 'broadcast_asset' as const, accountId: 'acc-1', assetKind: 'coupon' as const, 'aria-label': 'クーポンを選ぶ', placeholder: 'クーポンを選択してください', onChange: () => {} }
const field = () => screen.getByRole('button', { name: /クーポンを選ぶ/ })
const pickedName = () => document.querySelector('[data-choice-value]')?.textContent

it('読み込み中は、選んでいるクーポンを赤くせず読み込み中と出す', () => {
  render(<DeliverableAssetSelect {...base} candidates={[]} candidatesStatus="loading" value="c-1" fallbackName="春のクーポン" />)
  expect(document.body.textContent).toContain('読み込み中')
  expect(field().getAttribute('aria-invalid')).toBeNull()
  expect(list).not.toHaveBeenCalled()
})

it('読み込めなかった時は、読み込めなかったと出し、選べない扱いにしない', () => {
  render(<DeliverableAssetSelect {...base} candidates={[]} candidatesStatus="error" value="c-1" fallbackName="春のクーポン" />)
  expect(document.body.textContent).toContain('読み込めませんでした')
  expect(field().getAttribute('aria-invalid')).toBeNull()
})

it('配れるクーポンが0件で何も選んでいない時は、公開しているクーポンが無いと出す', () => {
  render(<DeliverableAssetSelect {...base} candidates={[]} candidatesStatus="ready" value="" />)
  expect(document.body.textContent).toContain('公開しているクーポンがありません')
  expect(field().getAttribute('aria-invalid')).toBeNull()
})

it('選んでいるクーポンが未公開になった時は、名前と「公開されていません」を赤く出す', async () => {
  list.mockResolvedValue({ success: true, data: [coupon('c-1', '春のクーポン', { status: 'draft' })] })
  render(<DeliverableAssetSelect {...base} candidates={[coupon('c-2', '夏のクーポン')]} candidatesStatus="ready" value="c-1" fallbackName="春のクーポン(保存時)" />)
  await waitFor(() => expect(document.body.textContent).toContain('公開されていません'))
  expect(pickedName()).toBe('春のクーポン')
  expect(field().getAttribute('aria-invalid')).toBe('true')
  expect(list).toHaveBeenCalledWith(expect.not.objectContaining({ deliverable: true }))
})

it('選んでいるクーポンが停止中になった時は、名前と「停止中です」を赤く出す', async () => {
  list.mockResolvedValue({ success: true, data: [coupon('c-1', '春のクーポン', { couponStoppedAt: '2026-12-01T00:00:00Z' })] })
  render(<DeliverableAssetSelect {...base} candidates={[]} candidatesStatus="ready" value="c-1" fallbackName="春のクーポン" />)
  await waitFor(() => expect(document.body.textContent).toContain('停止中です'))
  expect(pickedName()).toBe('春のクーポン')
  expect(field().getAttribute('aria-invalid')).toBe('true')
})

it('理由を確かめられない時も、保存していた名前と「今は選べません」を赤く出し、値を消さない', async () => {
  list.mockResolvedValue({ success: false, error: 'x' })
  const onChange = vi.fn()
  render(<DeliverableAssetSelect {...base} candidates={[]} candidatesStatus="ready" value="c-1" fallbackName="春のクーポン" onChange={onChange} />)
  await waitFor(() => expect(document.body.textContent).toContain('今は選べません'))
  expect(pickedName()).toBe('春のクーポン')
  expect(field().getAttribute('aria-invalid')).toBe('true')
  expect(onChange).not.toHaveBeenCalled()
})

it('候補にあるクーポンを選んでいる時は、名前だけを出し赤くしない', () => {
  render(<DeliverableAssetSelect {...base} candidates={[coupon('c-1', '春のクーポン')]} candidatesStatus="ready" value="c-1" />)
  expect(document.body.textContent).toContain('春のクーポン')
  expect(field().getAttribute('aria-invalid')).toBeNull()
  expect(list).not.toHaveBeenCalled()
})

it('読んである一覧を渡した時は読み直さず、期間が終わった物は「使える期間が終わっています」と出す', async () => {
  const ended = coupon('c-1', '冬のクーポン', { payload: { endsAt: '2026-01-31' }, publishedPayload: { endsAt: '2026-01-31' } })
  render(<DeliverableAssetSelect {...base} candidates={[]} allAssets={[ended]} candidatesStatus="ready" value="c-1" />)
  await waitFor(() => expect(document.body.textContent).toContain('使える期間が終わっています'))
  expect(pickedName()).toBe('冬のクーポン')
  expect(list).not.toHaveBeenCalled()
})

it('使える期間の前の物は「まだ使える期間の前です」と出す', async () => {
  const early = coupon('c-1', '夏のクーポン', { payload: { startsAt: '2099-07-01', endsAt: '2099-08-31' }, publishedPayload: { startsAt: '2099-07-01', endsAt: '2099-08-31' } })
  render(<DeliverableAssetSelect {...base} candidates={[]} allAssets={[early]} candidatesStatus="ready" value="c-1" />)
  await waitFor(() => expect(document.body.textContent).toContain('まだ使える期間の前です'))
})
