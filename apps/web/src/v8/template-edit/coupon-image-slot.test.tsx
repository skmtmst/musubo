// @vitest-environment happy-dom
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import type { BroadcastMessageAsset } from '@/lib/api'
import type { TemplateEditHost } from './host'

const state = vi.hoisted(() => ({
  role: 'owner' as string | null,
  assetsList: vi.fn(),
  mediaList: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '見本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => state.role }
})
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }) }))
vi.mock('@/components/auto-replies/inline-action-list', async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  useActionOptions: () => ({ tags: [], fields: [], marks: [], scenarios: [], vars: [], notificationRules: [] }),
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
      broadcastMessageAssets: {
        ...actual.api.broadcastMessageAssets,
        list: state.assetsList,
        folders: { list: async () => ({ success: true, data: [] }) },
      },
      media: {
        ...actual.api.media,
        list: state.mediaList,
        contentUrl: (id: string, accountId: string) => `/api/media/${id}/content?accountId=${accountId}`,
      },
      coupons: {
        ...actual.api.coupons,
        stats: async () => ({ success: true, data: {} }),
      },
    },
  }
})

vi.mock('@/components/shared/hq-media-picker-dialog', () => ({
  default: ({ open, onSelect }: { open: boolean; onSelect: (item: { id: string; url: string }) => void }) => open
    ? <button type="button" onClick={() => onSelect({ id: 'hq-media-1', url: 'https://cdn.example.test/hq.png' })}>統括の画像を使う</button> : null,
}))

import TemplateAssetEditor from './asset'

const basicsCard = () => document.getElementById('coupon-basics')!.closest<HTMLElement>('[data-design-part="card"]')!

beforeEach(() => {
  state.role = verifiedStaffRole('owner')
  state.assetsList.mockReset().mockResolvedValue({ success: true, data: [] })
  state.mediaList.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'media-1',
        lineAccountId: 'account-a',
        folderId: null,
        kind: 'image',
        filename: 'coupon.png',
        mimeType: 'image/png',
        sizeBytes: 1200,
        width: 800,
        height: 800,
        durationMs: null,
        url: 'https://cdn.example.test/coupon.png',
        uploadedBy: 'オーナー',
        createdAt: '2026-10-01T00:00:00+09:00',
        usageCount: 0,
      }],
      total: 1,
      limit: 20,
      offset: 0,
    },
  })
})

afterEach(() => {
  cleanup()
  verifiedStaffRole(null)
})

describe('クーポンの画像欄の段組みと操作維持', () => {
  it('独立クーポンは「画像と特典」の左に通常MediaSlot、右に特典を並べ、切り抜きへ進む', async () => {
    render(<TemplateAssetEditor kind="coupon" />)
    const section = basicsCard()
    expect(within(section).getByRole('heading', { name: '画像と特典' })).toBeTruthy()
    const row = section.querySelector<HTMLElement>('[data-coupon-media-row]')!
    expect(within(row).getByLabelText('クーポンタイプ')).toBeTruthy()

    const slot = within(section).getByRole('group', { name: '画像を追加' })
    expect(slot.getAttribute('data-size')).toBe('regular')
    expect(slot.hasAttribute('data-image-frame')).toBe(false)

    const fileInput = section.querySelector<HTMLInputElement>('input[type="file"][aria-label="画像を追加（ファイル）"]')!
    const file = new File(['png'], 'sample.png', { type: 'image/png' })
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [file] } })
    })
    expect(await screen.findByText('画像を正方形に切り取る')).toBeTruthy()
  })

  it('統括のクーポンは、枠から統括の登録メディアを開き、選んだ画像を保存の中身に入れる', async () => {
    const onSave = vi.fn()
    const host: TemplateEditHost = { description: '統括の見本', folders: [], folder: '', onFolderChange: vi.fn(), busy: false, onSave, onCancel: vi.fn() }
    render(<TemplateAssetEditor kind="coupon" host={host} />)
    fireEvent.click(within(basicsCard()).getByRole('button', { name: '画像を選ぶ' }))
    fireEvent.click(await screen.findByRole('button', { name: '統括の画像を使う' }))
    expect(within(basicsCard()).getByRole('button', { name: '削除する' })).toBeTruthy()
    expect(state.mediaList).not.toHaveBeenCalled()
    expect(basicsCard().innerHTML).toContain('https://cdn.example.test/hq.png')
  })

  it('統括ひな形や抽選付きの既存クーポンも同じ形（左に通常MediaSlot、右にクーポン名・獲得条件と特典）', async () => {
    const host: TemplateEditHost = {
      description: '統括の見本',
      folders: [],
      folder: '',
      onFolderChange: vi.fn(),
      busy: false,
      onSave: vi.fn(),
      onCancel: vi.fn(),
    }
    const first = render(<TemplateAssetEditor kind="coupon" host={host} />)
    const hostSection = basicsCard()
    const hostRow = hostSection.querySelector<HTMLElement>('[data-coupon-media-row]')!
    expect(within(hostRow).getByRole('group', { name: '画像を追加' }).hasAttribute('data-image-frame')).toBe(false)
    expect(within(hostRow).getByRole('group', { name: '画像を追加' }).getAttribute('data-size')).toBe('regular')
    expect(within(hostRow).getByLabelText('クーポン名')).toBeTruthy()
    expect(within(hostRow).getByLabelText('クーポンタイプ')).toBeTruthy()
    first.unmount()

    const lotteryCoupon: BroadcastMessageAsset = {
      id: 'coupon-lottery',
      lineAccountId: 'account-a',
      kind: 'coupon',
      name: '旧抽選クーポン',
      folderId: null,
      publishedVersion: 0,
      draftRevision: 1,
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
      payload: {
        title: '旧抽選クーポン',
        startsAt: '2026-10-01T00:00',
        endsAt: '2026-11-01T00:00',
        lottery: true,
        lotteryRate: 20,
        winnerLimit: 100,
      },
    }
    render(<TemplateAssetEditor kind="coupon" existing={lotteryCoupon} />)
    const lotterySection = basicsCard()
    const lotteryRow = lotterySection.querySelector<HTMLElement>('[data-coupon-media-row]')!
    expect(within(lotteryRow).getByLabelText('獲得条件')).toBeTruthy()
    expect(within(lotteryRow).getByRole('group', { name: '画像を追加' }).getAttribute('data-size')).toBe('regular')
  })

  it('閲覧のみでは画像変更操作を理由付きで拒む', async () => {
    state.role = verifiedStaffRole('viewer')
    const existing: BroadcastMessageAsset = {
      id: 'coupon-img',
      lineAccountId: 'account-a',
      kind: 'coupon',
      name: '画像付きクーポン',
      folderId: null,
      publishedVersion: 1,
      draftRevision: 0,
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
      payload: {
        title: '画像付きクーポン',
        imageUrl: 'https://cdn.example.test/coupon.png',
        startsAt: '2026-10-01T00:00',
        endsAt: '2026-11-01T00:00',
      },
    }
    render(<TemplateAssetEditor kind="coupon" existing={existing} />)
    const section = basicsCard()
    expect(section.querySelector('[data-coupon-media-row]')).toBeTruthy()
    for (const label of ['差し替える', '削除する', '登録メディアから選択する']) {
      const button = within(section).getByRole('button', { name: label })
      expect(button.getAttribute('aria-disabled')).toBe('true')
    }
  })
})
