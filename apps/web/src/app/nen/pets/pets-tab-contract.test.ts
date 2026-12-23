// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NenPetListData, NenPetRow } from '@/lib/nen-pets-api'

const fetchApi = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, fetchApi }
})
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/nen/pets',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
}))

import PetsV8 from '@/v8/nen-pets/pets'

const HERE = dirname(fileURLToPath(import.meta.url))
// コンテナクエリ・列幅・省略表示のCSS規則はDOM単体描画では実寸計測できないためCSS文字確認を残す。
const CSS = readFileSync(join(HERE, '../../../v8/nen-pets/pets.module.css'), 'utf8')

const PET: NenPetRow = {
  id: 'pet-1', name: 'こむぎ', callName: 'こむぎちゃん', gender: 'female', animalType: 'dog', breed: '柴', birthday: '2022-04-03', ageLabel: '4歳',
  weightKg: 9.2, neutered: 'yes', activityLevel: 'normal', activityLabel: 'ふつう', productName: null,
  feeding: { dailyKcal: 560, dailyGrams: 128, factorLabel: '避妊・去勢済み', stageLabel: '成犬', venisonGrams: 12, venisonKcal: 56, treatName: null },
  imageUrl: null, updatedAt: '2026-09-28T10:00:00+09:00', weightUpdatedAt: '2026-09-28T10:00:00+09:00', weightStale: false,
  owner: { friendId: 'friend-1', name: '飼い主A', pictureUrl: null, customerId: '10234' },
}

const LIST: NenPetListData = {
  items: [PET], total: 1, page: 1, pageSize: 10,
  kpis: { total: 1, dogs: 1, cats: 0, newThisMonth: 1, computable: 1, staleWeight: 0 },
  products: [], treatLimitPercent: 10,
}

beforeEach(() => {
  fetchApi.mockResolvedValue({ success: true, data: LIST })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('V8 ペット一覧の操作と狭幅', () => {
  it('行の操作を共通の行メニュー1つにまとめ、省略項目へ全文titleを付ける', async () => {
    const { container } = render(React.createElement(PetsV8, { accountId: 'account-a', tab: 'pets', onTab: vi.fn() }))
    expect(await screen.findByText('こむぎ')).toBeTruthy()
    expect(container.querySelectorAll('[data-row-menu]')).toHaveLength(1)
    expect(container.querySelector('[title="済み"]')).not.toBeNull()
    expect(container.querySelector('[title="ふつう"]')).not.toBeNull()
    expect(container.querySelector('[title="（未設定）"]')).not.toBeNull()
  })

  it('操作列の幅確保・狭幅での列非表示・1行省略のCSS規則を持つ', () => {
    expect(CSS).toMatch(/\.colMenu \{ width: var\(--tpl-nph-menu-size\); \}/)
    expect(CSS).toMatch(/> th,\s*[\s\S]*?> td \{[^}]*min-width: 0/)
    expect(CSS).toContain('@container v8-page (max-width: 1099px)')
    for (const column of ['Age', 'Neutered', 'Activity']) {
      expect(CSS).toContain('th.col' + column)
      expect(CSS).toContain('td.col' + column)
    }
    expect(CSS).toMatch(/\.cell \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap/)
  })
})
