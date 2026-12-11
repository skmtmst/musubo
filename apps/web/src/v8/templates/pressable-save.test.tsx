// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * 押せる保存（2026-12-11 オーナー決定の案 A）：店のカルーセル・質問の作る・編集。
 * 必須が空でも主保存を押せ、押すと送らずに「保存できません。〜」と足りない欄の赤枠を出し、最初の欄へ移る。
 */
const state = vi.hoisted(() => ({ search: '', get: vi.fn(), create: vi.fn(), update: vi.fn(), publish: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams(state.search) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a-1', selectedAccount: { name: '店' }, accounts: [], loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/components/auto-replies/inline-action-list', () => ({ useActionOptions: () => ({ tags: [], fields: [], marks: [], scenarios: [], vars: [], templates: [], reminders: [], events: [], notificationRules: [] }) }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    templates: { ...actual.api.templates, get: state.get, create: state.create, update: state.update, publish: state.publish },
    folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
    tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
    scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
  } }
})

import Carousel from './carousel'
import QuestionNewV8 from './question-new'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const missingLine = () => document.querySelector('[role="alert"][data-missing-input]')
const primary = () => screen.getByRole('button', { name: '保存して公開' }) as HTMLButtonElement
const nothingSent = () => { expect(state.create).not.toHaveBeenCalled(); expect(state.update).not.toHaveBeenCalled(); expect(state.publish).not.toHaveBeenCalled() }

beforeEach(() => { verifiedStaffRole('owner'); state.search = '' })
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.resetAllMocks() })

describe('カルーセルの押せる保存', () => {
  it('カルーセルを作る：何も入れずに押すと送らず、名前と本文を赤くして名前へ移る', async () => {
    render(<Carousel />)
    expect(primary().disabled).toBe(false)
    expect(missingLine()).toBeNull()
    await act(async () => { fireEvent.click(primary()) })
    nothingSent()
    expect(missingLine()?.textContent).toBe('保存できません。テンプレート名・カード 1 の本文を入れてください。')
    const name = screen.getByPlaceholderText('例：夏の定番5点')
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByLabelText(/本文（/).getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(name))
  })

  it('カルーセルを編集：本文を空にすると押せ、押すと送らずに本文を赤くして移る', async () => {
    state.search = 'id=tpl-1'
    state.get.mockResolvedValue({ success: true, data: { id: 'tpl-1', name: '夏の定番カルーセル', accountId: 'a-1', folderId: null, publishedVersion: 1, draftRevision: 1, carouselTapLimitMode: 'none', carouselTapLimitText: null, carouselActions: null,
      messageContent: JSON.stringify([{ title: '1枚目', text: '夏のおすすめ', actions: [{ type: 'message', label: '詳しく見る', text: '詳細' }] }]) } })
    render(<Carousel />)
    await screen.findByDisplayValue('夏のおすすめ')
    const text = screen.getByLabelText(/本文（/)
    fireEvent.change(text, { target: { value: '' } })
    expect(primary().disabled).toBe(false)
    await act(async () => { fireEvent.click(primary()) })
    nothingSent()
    expect(missingLine()?.textContent).toBe('保存できません。カード 1 の本文を入れてください。')
    expect(text.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(text))
  })
})

describe('質問の押せる保存', () => {
  it('質問を作る：何も入れずに押すと送らず、名前と質問文を赤くして名前へ移る', async () => {
    render(<QuestionNewV8 />)
    await waitFor(() => expect(primary().disabled).toBe(false))
    await act(async () => { fireEvent.click(primary()) })
    nothingSent()
    expect(missingLine()?.textContent).toBe('保存できません。テンプレート名・質問文を入れてください。')
    expect(screen.getByLabelText(/質問文（/).getAttribute('aria-invalid')).toBe('true')
    const name = screen.getByLabelText('テンプレート名')
    expect(name.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(name))
  })

  it('質問を編集：質問文を空にすると押せ、押すと送らずに質問文を赤くして移る', async () => {
    state.search = 'id=question-1'
    state.get.mockResolvedValue({ success: true, data: { name: '質問', accountId: 'a-1', question: { text: 'よろしいですか', tapMode: 'single', choices: [{ key: 'yes', label: 'はい', behavior: 'none' }] }, usedBy: { scenarios: [] }, publishedVersion: 1, draftRevision: 1 } })
    render(<QuestionNewV8 />)
    const text = await screen.findByDisplayValue('よろしいですか')
    fireEvent.change(text, { target: { value: '' } })
    expect(primary().disabled).toBe(false)
    await act(async () => { fireEvent.click(primary()) })
    nothingSent()
    expect(missingLine()?.textContent).toBe('保存できません。質問文を入れてください。')
    expect(text.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(text))
  })
})
