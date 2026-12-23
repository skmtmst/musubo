// @vitest-environment happy-dom
/*
 * 友だち追加URL編集窓のフォルダ任意入力・ラベル・識別子ロックを実描画で確かめる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EntryRoute } from '@line-crm/shared'

const fx = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      entryRoutes: {
        ...actual.api.entryRoutes,
        create: fx.create,
        update: fx.update,
        get: fx.get,
      },
      pools: {
        ...actual.api.pools,
        listAccounts: vi.fn().mockResolvedValue({ success: true, data: [] }),
      },
    },
  }
})

import EditRouteModal from '@/v8/inflow-links/edit-route-dialog'

const existingRoute: EntryRoute = {
  id: 'route-1',
  refCode: 'shop-qr',
  genre: 'SNS',
  name: '店頭QR',
  tagId: null,
  scenarioId: null,
  redirectUrl: null,
  poolId: null,
  introTemplateId: null,
  runAccountFriendAddScenarios: true,
  isActive: true,
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.create.mockResolvedValue({ success: true, data: existingRoute })
  fx.update.mockResolvedValue({ success: true, data: { ...existingRoute, genre: null } })
})

afterEach(cleanup)

describe('友だち追加URL編集窓の入力と保存', () => {
  it('フォルダを空欄にしても保存でき、未分類として null を送る', async () => {
    const onSaved = vi.fn()
    render(
      React.createElement(EditRouteModal, {
        route: existingRoute,
        pools: [],
        scenarios: [],
        templates: [],
        tags: [],
        existingGenres: ['SNS'],
        accountId: 'acc-1',
        onClose: () => {},
        onSaved,
      }),
    )
    const genreInput = screen.getByLabelText('フォルダ') as HTMLInputElement
    expect(genreInput.closest('[data-form-requirement]')?.getAttribute('data-form-requirement')).toBe('optional')
    expect(screen.getByText('流入元の名前')).toBeTruthy()
    expect(document.body.textContent).not.toContain('ジャンル（協力会社')
    expect(document.body.textContent).not.toContain('名前（ジャンル内')

    fireEvent.change(genreInput, { target: { value: '   ' } })

    const save = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    fireEvent.click(save)

    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))
    expect(fx.update).toHaveBeenCalledWith('route-1', expect.objectContaining({ genre: null }))
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('作成済みの識別子は変更できず、理由を近くに表示する', () => {
    render(
      React.createElement(EditRouteModal, {
        route: existingRoute,
        pools: [],
        scenarios: [],
        templates: [],
        tags: [],
        existingGenres: ['SNS'],
        accountId: 'acc-1',
        onClose: () => {},
        onSaved: () => {},
      }),
    )
    const refInput = screen.getByPlaceholderText('例：youtube') as HTMLInputElement
    expect(refInput.disabled).toBe(true)
    expect(screen.getByText(/URLに出る識別子は作成後に変更できません/)).toBeTruthy()
  })
})
