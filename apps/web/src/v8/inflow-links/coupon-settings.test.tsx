// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BroadcastMessageAsset } from '@/lib/api'

const list = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, list }, folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) } },
  }
})
import CouponSettings from './coupon-settings'

afterEach(cleanup)
beforeEach(() => { list.mockReset().mockResolvedValue({ success: true, data: [] }) })

const period = { startsAt: '2026-01-01', endsAt: '2099-12-31', title: '春', description: '会計から10%引き' }
const coupon = (id: string, name: string, extra: Partial<BroadcastMessageAsset> = {}, payload: Record<string, unknown> = {}): BroadcastMessageAsset => ({
  id, name, kind: 'coupon', lineAccountId: 'acc-1', createdAt: '', updatedAt: '', status: 'published', publishedVersion: 1,
  payload: { ...period, ...payload }, publishedPayload: { ...period, ...payload }, ...extra,
})
const chosen = (couponAssetId: string) => ({ couponEnabled: true, couponAssetId, couponAudience: 'new_friends' as const })
const pickedName = () => document.querySelector('[data-choice-value]')?.textContent

// 決まり2: 渡す条件の説明は帯にせず、題の横の「？」へ入れる。
it('渡す条件は帯に出さず題の「？」に入れる', async () => {
  render(<CouponSettings accountId="acc-1" value={{ couponEnabled: true, couponAssetId: null, couponAudience: 'new_friends' }} onChange={() => {}} />)
  await screen.findByText('読み取った人にクーポンを渡す')
  expect(screen.queryByText(/1人1回だけ渡します/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'クーポンを渡す条件の説明' }))
  expect(await screen.findByText(/1人1回だけ渡します/)).toBeTruthy()
})

it.each([
  ['停止中', coupon('c-1', '春のクーポン', { couponStoppedAt: '2026-12-01T00:00:00Z' }), '停止中です'],
  ['未公開', coupon('c-1', '春のクーポン', { status: 'draft', publishedVersion: 0 }), '公開されていません'],
  ['期限切れ', coupon('c-1', '春のクーポン', {}, { endsAt: '2026-01-31' }), '使える期間が終わっています'],
])('選んでいたクーポンが%sになった時は、空に見せず名前と理由を赤く出す', async (_, asset, reason) => {
  list.mockResolvedValue({ success: true, data: [asset, coupon('c-2', '夏のクーポン')] })
  const onChange = vi.fn()
  render(<CouponSettings accountId="acc-1" value={chosen('c-1')} onChange={onChange} />)
  await waitFor(() => expect(document.body.textContent).toContain(reason))
  expect(pickedName()).toBe('春のクーポン')
  expect(document.querySelector('#route-coupon')?.getAttribute('aria-invalid')).toBe('true')
  expect(onChange).not.toHaveBeenCalled()
  expect(list).toHaveBeenCalledTimes(1)
})

it('読み込み中は選んでいるクーポンを赤くせず読み込み中と出し、読めない時は読み込めなかったと出す', async () => {
  let resolve: (value: unknown) => void = () => {}
  list.mockReturnValue(new Promise((r) => { resolve = r }))
  render(<CouponSettings accountId="acc-1" value={chosen('c-1')} onChange={() => {}} />)
  expect(document.body.textContent).toContain('読み込み中')
  expect(document.querySelector('#route-coupon')?.getAttribute('aria-invalid')).toBeNull()
  resolve({ success: false, error: 'x' })
  await waitFor(() => expect(document.body.textContent).toContain('クーポンを読み込めませんでした'))
  expect(document.querySelector('#route-coupon')?.getAttribute('aria-invalid')).toBeNull()
})

it('渡せるクーポンを選んでいる時は名前を出し、赤くしない', async () => {
  list.mockResolvedValue({ success: true, data: [coupon('c-1', '春のクーポン')] })
  render(<CouponSettings accountId="acc-1" value={chosen('c-1')} onChange={() => {}} />)
  await waitFor(() => expect(pickedName()).toBe('春のクーポン'))
  expect(document.querySelector('#route-coupon')?.getAttribute('aria-invalid')).toBeNull()
})
