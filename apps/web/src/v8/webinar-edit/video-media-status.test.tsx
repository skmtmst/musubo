// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    search: '',
    getWebinar: vi.fn(),
    getEditor: vi.fn(),
    listCtas: vi.fn(),
    mediaList: vi.fn(),
    update: vi.fn(),
    saveEditor: vi.fn(),
    videoAsset: vi.fn(),
    notifications: vi.fn(),
    actions: vi.fn(),
    saveNotifications: vi.fn(),
    testNotifications: vi.fn(),
    previewTestRecipients: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/webinars/edit',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '本店', liffId: 'liff-1' }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    webinarApi: {
      ...actual.webinarApi,
      get: (...args: unknown[]) => fx.getWebinar(...args),
      editor: (...args: unknown[]) => fx.getEditor(...args),
      listCtas: (...args: unknown[]) => fx.listCtas(...args),
      listFolders: vi.fn(async () => ({ data: [] })),
      update: (...args: unknown[]) => fx.update(...args),
      saveEditor: (...args: unknown[]) => fx.saveEditor(...args),
      videoAsset: (...args: unknown[]) => fx.videoAsset(...args),
      notifications: (...args: unknown[]) => fx.notifications(...args),
      actions: (...args: unknown[]) => fx.actions(...args),
      saveNotifications: (...args: unknown[]) => fx.saveNotifications(...args),
      testNotifications: (...args: unknown[]) => fx.testNotifications(...args),
      testNotificationRecipients: (...args: unknown[]) => fx.previewTestRecipients(...args),
    },
    api: {
      ...actual.api,
      media: {
        ...actual.api.media,
        list: (...args: unknown[]) => fx.mediaList(...args),
      },
    },
  }
})

import WebinarEditV8 from './edit'
import VideoPane from './video'
import type { EditContext, WizardChrome } from './types'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const chrome: WizardChrome = {
  title: 'ウェビナーを編集',
  steps: [],
  currentKey: 'video',
  footer: null,
} as unknown as WizardChrome

const makeCtx = (id: string, onWebinarSaved = vi.fn()): EditContext => ({
  webinar: {
    id,
    accountId: 'acc-1',
    title: `見本${id}`,
    slug: `sample-${id}`,
    status: 'draft',
    durationSeconds: 1800,
    videoMediaId: 'med-1',
    videoPrefix: null,
    publicationStartsAt: null,
    publicationEndsAt: null,
    schedule: [],
  },
  editor: {
    version: 1,
    deliveryKind: 'ondemand',
    actionPolicy: { missingResultPolicy: 'retry_next_day' },
  },
  readOnly: false,
  onWebinarSaved,
  onEditorSaved: vi.fn(),
} as unknown as EditContext)

beforeEach(() => {
  vi.clearAllMocks()
  fx.search = ''
  fx.mediaList.mockResolvedValue({ success: true, data: { items: [{ id: 'med-1', filename: 'intro.mp4', kind: 'video' }] } })
  fx.videoAsset.mockResolvedValue({ data: { asset: null } })
  fx.listCtas.mockResolvedValue({ data: { items: [] } })
  fx.saveEditor.mockResolvedValue({ data: { version: 2, deliveryKind: 'on_demand', publicPage: { url: null }, actionPolicy: { missingResultPolicy: 'retry_next_day' } } })
})

afterEach(() => {
  cleanup()
})

const fieldValue = (dialog: HTMLElement) => dialog.querySelector('[data-entity-picker-field] [data-choice-value]')?.textContent ?? ''

describe('動画を差し替える窓の「動画」の読み込みの状態', () => {
  it('登録メディアを読めない時は、保存した動画の欄に「読み込めませんでした」と出し、「今は選べません」と言わない', async () => {
    fx.mediaList.mockReset()
    fx.mediaList.mockResolvedValueOnce({ success: false, error: 'offline' })
    fx.mediaList.mockResolvedValue({ success: true, data: { items: [{ id: 'med-2', filename: 'other.mp4', kind: 'video' }] } })
    render(<VideoPane ctx={makeCtx('wb-a', vi.fn())} chrome={chrome} onDirtyChange={vi.fn()} registerSave={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /動画を差し替える|差し替える/ }))
    const dialog = await screen.findByRole('dialog', { name: '動画を差し替える' })
    await waitFor(() => expect(fieldValue(dialog)).toBe('動画を読み込めませんでした'))
    expect(dialog.querySelector('[data-entity-picker-field] [aria-invalid="true"]')).toBeNull()
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'もう一度読み込む' })[0])
    await waitFor(() => expect(fx.mediaList).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(fieldValue(dialog)).toBe('今の動画'))
  })

  it('読み込み中は、保存した動画を「今は選べません」と言わない', async () => {
    fx.mediaList.mockReset()
    fx.mediaList.mockReturnValue(new Promise(() => {}))
    render(<VideoPane ctx={makeCtx('wb-a', vi.fn())} chrome={chrome} onDirtyChange={vi.fn()} registerSave={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /動画を差し替える|差し替える/ }))
    const dialog = await screen.findByRole('dialog', { name: '動画を差し替える' })
    await waitFor(() => expect(fieldValue(dialog)).toContain('読み込み中'))
    expect(fieldValue(dialog)).not.toMatch(/今は選べません|現在は選べません/)
  })
})

const confirmOf = (dialog: HTMLElement) => within(dialog).getAllByRole('button').filter((button) => /^(選択する|選ぶ)$/.test(button.textContent ?? '')).at(-1) as HTMLButtonElement

it('登録メディアを読めない時も、窓に失敗を出したまま「選ばない」を選べる', async () => {
  fx.mediaList.mockReset()
  fx.mediaList.mockResolvedValue({ success: false, error: 'offline' })
  render(<VideoPane ctx={makeCtx('wb-a', vi.fn())} chrome={chrome} onDirtyChange={vi.fn()} registerSave={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: /動画を差し替える|差し替える/ }))
  const dialog = await screen.findByRole('dialog', { name: '動画を差し替える' })
  await waitFor(() => expect(fieldValue(dialog)).toBe('動画を読み込めませんでした'))
  fireEvent.click(within(dialog).getByRole('button', { name: '動画' }))
  const picker = screen.getAllByRole('dialog').at(-1)!
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  fireEvent.click(within(picker).getByRole('radio', { name: '選ばない' }))
  expect(confirmOf(picker).disabled).toBe(false)
})
