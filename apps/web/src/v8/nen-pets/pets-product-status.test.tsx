// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
/*
 * マイペットの「主食で絞り込む」は、URL で選んだ主食を、一覧の読み込み中・失敗の時に
 * 「今は選べません」と言わない。読めなかった時は窓の「もう一度読み込む」で読み直せる。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NenPetListData, NenPetRow } from '@/lib/nen-pets-api'
import type { NenFeedingData } from '@/lib/nen-ranks-api'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fetchApi = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, fetchApi }
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/nen/pets',
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => role.value }
})

import { ApiError, api } from '@/lib/api'
import PetsV8, { type PetTab } from './pets'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const KOMUGI: NenPetRow = {
  id: 'pet-komugi', name: 'こむぎ', callName: 'こむぎちゃん', gender: 'female', animalType: 'dog', breed: '柴', birthday: '2022-04-03', ageLabel: '4歳',
  weightKg: 9.2, neutered: 'yes', activityLevel: 'normal', activityLabel: 'ふつう', productName: 'ドライフード（成犬）',
  feeding: { dailyKcal: 560, dailyGrams: 128, factorLabel: '避妊・去勢済み', stageLabel: '成犬', venisonGrams: 12, venisonKcal: 56, treatName: null },
  imageUrl: null, updatedAt: '2026-09-28T10:00:00+09:00', weightUpdatedAt: '2026-09-28T10:00:00+09:00', weightStale: false,
  owner: { friendId: 'friend-3', name: '見本 169', pictureUrl: null, customerId: '10234' },
}
const HANA: NenPetRow = { ...KOMUGI, id: 'pet-hana', name: 'ハナ', callName: 'ハナちゃん', animalType: 'cat', breed: '雑種', weightStale: true, weightUpdatedAt: '2026-06-12T10:00:00+09:00', feeding: { ...KOMUGI.feeding!, venisonGrams: null, stageLabel: 'シニア' } }
const LIST: NenPetListData = {
  items: [KOMUGI, HANA], total: 2, page: 1, pageSize: 10,
  kpis: { total: 8, dogs: 4, cats: 3, newThisMonth: 2, computable: 5, staleWeight: 2 },
  products: [], treatLimitPercent: 10,
}
const FEEDING: NenFeedingData = {
  products: [
    { id: 'st-1', name: 'ドライフード（成犬・成猫用）', kcalPer100g: 380, isDefault: true, kind: 'staple' },
    { id: 'st-2', name: 'ウェットフード', kcalPer100g: 90, isDefault: false, kind: 'staple' },
    { id: 'nen-1', name: '然 鹿肉ジャーキー', kcalPer100g: 330, isDefault: true, kind: 'nen' },
  ],
  treatLimitPercent: 10,
  petCount: 8,
}

let host: HTMLDivElement
let root: Root

async function settle(ms = 30) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })
}
async function render(tab: PetTab) {
  await act(async () => { root.render(<PetsV8 accountId="acc-1" tab={tab} onChangeTab={() => {}} />) })
  await settle()
}
const buttons = () => Array.from(document.querySelectorAll('button'))
const byText = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button,a')].find((b) => b.textContent?.trim() === text)
const byLabel = (label: string) => buttons().find((b) => b.getAttribute('aria-label') === label)
async function click(target: Element | undefined) {
  expect(target).toBeTruthy()
  await act(async () => { fireEvent.click(target!) })
  await settle()
}
const listCalls = () => fetchApi.mock.calls.filter(([path]) => String(path).startsWith('/api/nen/pets?') && !String(path).includes('pageSize=all'))

const QUERY = encodeURIComponent(JSON.stringify({ q: '', species: '', product: 'st-1', weight: '', sort: 'updated_desc' }))
const productValue = () => (document.querySelector('[aria-label="主食で絞り込む"]')?.closest('[data-entity-picker-field]') as HTMLElement | null)?.textContent ?? ''

describe('主食で絞り込むの読み込みの状態', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', `/?query=${QUERY}`)
    document.documentElement.dataset.theme = 'v8'
    role.value = verifiedStaffRole('owner')
    LIST.products = [{ id: 'st-1', name: 'いつものごはん' }]
    fetchApi.mockReset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => { root.unmount() })
    host.remove()
    delete document.documentElement.dataset.theme
    window.history.replaceState(null, '', '/')
  })

  it('一覧を読めない時は、選んだ主食を「今は選べません」と言わず、窓から読み直すと名前に戻る', async () => {
    let calls = 0
    fetchApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/nen/pets?')) { calls += 1; return calls === 1 ? { success: false, error: 'offline' } : { success: true, data: LIST } }
      if (path.startsWith('/api/nen/feeding-products')) return { success: true, data: FEEDING }
      return { success: true, data: {} }
    })
    await render('pets')
    expect(productValue()).toContain('主食を読み込めませんでした')
    expect(productValue()).not.toMatch(/今は選べません|現在は選べません/)
    await click(document.querySelector('[aria-label="主食で絞り込む"]') ?? undefined)
    const dialogs = screen.getAllByRole('dialog')
    expect(within(dialogs[dialogs.length - 1]).getByRole('radio', { name: /すべて/ })).toBeTruthy()
    await click(within(dialogs[dialogs.length - 1]).getByRole('button', { name: 'もう一度読み込む' }))
    expect(productValue()).toContain('いつものごはん')
  })

  it('「主食：未設定」は一覧を読めない時も固定の選択肢として出す', async () => {
    window.history.replaceState(null, '', `/?query=${encodeURIComponent(JSON.stringify({ q: '', species: '', product: 'none', weight: '', sort: 'updated_desc' }))}`)
    fetchApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/nen/pets?')) return { success: false, error: 'offline' }
      return { success: true, data: {} }
    })
    await render('pets')
    expect(productValue()).toContain('主食：未設定')
    await click(document.querySelector('[aria-label="主食で絞り込む"]') ?? undefined)
    const dialogs = screen.getAllByRole('dialog')
    expect(within(dialogs[dialogs.length - 1]).getByRole('radio', { name: /未設定/ })).toBeTruthy()
  })

  it('読み込み中は、選んだ主食を「今は選べません」と言わない', async () => {
    fetchApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/nen/pets?')) return new Promise(() => {})
      return { success: true, data: {} }
    })
    await render('pets')
    expect(productValue()).toContain('読み込み中')
  })

  it('読み終えて選んだ主食が無い時だけ、選び直しを求める', async () => {
    LIST.products = [{ id: 'st-2', name: '別のごはん' }]
    fetchApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/nen/pets?')) return { success: true, data: LIST }
      return { success: true, data: {} }
    })
    await render('pets')
    expect(productValue()).toContain('主食は今は選べません')
  })
})
