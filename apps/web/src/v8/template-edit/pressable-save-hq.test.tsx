// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * 押せる保存（2026-12-11 オーナー決定の案 A）：統括のひな形（作る・編集）と、一斉配信の吹き出しの引き出し（店・統括）。
 * 必須が空でも主保存を押せ、押すと保存せずに「保存できません。〜」と足りない欄の赤枠を出し、最初の欄へ移る。
 */
const state = vi.hoisted(() => ({ onSave: vi.fn(), create: vi.fn(), update: vi.fn(), assetsCreate: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams(''), usePathname: () => '/hq/templates' }))
vi.mock('next/link', () => ({ default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a-1', selectedAccount: { name: '店' }, accounts: [{ id: 'a-1', name: '店' }], loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/components/shared/drawer', () => ({ default: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <div>{children}{footer}</div> }))
vi.mock('@/components/auto-replies/inline-action-list', async original => ({ ...await original<Record<string, unknown>>(), useActionOptions: () => ({ tags: [], fields: [], marks: [], scenarios: [], vars: [], templates: [], reminders: [], events: [], notificationRules: [] }) }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    templates: { ...actual.api.templates, create: state.create, update: state.update, get: vi.fn() },
    broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, create: state.assetsCreate, folders: { list: async () => ({ success: true, data: [] }) } },
    folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
    tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
    scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
    friendFields: { list: async () => ({ success: true, data: [] }) },
    commonVars: { list: async () => ({ success: true, data: [] }) },
  } }
})

import TemplateMessageEditor from './message'
import TemplateRichEditor from './rich'
import TemplateRichVideoEditor from './rich-video'
import TemplateAssetEditor from './asset'
import Carousel from '../templates/carousel'
import QuestionNewV8 from '../templates/question-new'
import type { TemplateEditHost, TemplateHostContent } from './host'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const host = (extra: Partial<TemplateEditHost> = {}): TemplateEditHost => ({ description: '統括の見本', folders: [], folder: '', onFolderChange: vi.fn(), busy: false, onSave: state.onSave, onCancel: vi.fn(), ...extra })
const missingLine = () => document.querySelector('[role="alert"][data-missing-input]')
const video = { video: { originalContentUrl: 'https://worker.example/v.mp4', previewImageUrl: 'https://worker.example/p.jpg', area: { x: 0, y: 0, width: 1040, height: 520 } }, baseUrl: 'https://worker.example/map', altText: '動画が届きました', baseSize: { width: 1040, height: 520 }, actions: [] }
const content: Record<string, TemplateHostContent> = {
  rich_message: { kind: 'rich_message', name: '', payload: { baseUrl: 'https://worker.example/rich', baseSize: { width: 1040, height: 1040 }, shape: '1', tapAreas: [{ label: 'A', x: 0, y: 0, width: 100, height: 100, actionType: 'none' }] }, media: [] },
  rich_video: { kind: 'rich_video', name: '', messageContent: JSON.stringify(video), media: [] },
  carousel: { kind: 'carousel', name: '', messageContent: JSON.stringify([{ title: '1枚目', text: '本文', actions: [] }]), tapLimitMode: 'none', tapLimitText: null },
  question: { kind: 'question', name: '', question: { text: 'よろしいですか', tapMode: 'single', choices: [{ key: 'yes', label: 'はい', behavior: 'none' }] }, messageContent: 'よろしいですか' },
  coupon: { kind: 'coupon', name: '', payload: { title: '夏の券', startsAt: '2026-07-01T00:00', endsAt: '2026-08-01T00:00', instructions: 'お会計の前に見せてください', couponType: 'free' } },
  research: { kind: 'research', name: '', payload: {} },
}

beforeEach(() => { verifiedStaffRole('owner'); state.onSave.mockReset().mockResolvedValue(true) })
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.clearAllMocks() })

async function pressAndCheck(label: string | RegExp, firstMissing: string, nameField: () => HTMLElement) {
  const save = screen.getAllByRole('button', { name: label }).find(button => button.getAttribute('data-variant') === 'primary') as HTMLButtonElement
  expect(save.disabled).toBe(false)
  expect(save.getAttribute('aria-description')).toBeNull()
  expect(missingLine()).toBeNull()
  await act(async () => { fireEvent.click(save) })
  expect(state.onSave).not.toHaveBeenCalled(); expect(state.create).not.toHaveBeenCalled(); expect(state.assetsCreate).not.toHaveBeenCalled()
  expect(missingLine()?.textContent).toMatch(new RegExp(`^保存できません。${firstMissing}`))
  const field = nameField()
  expect(field.getAttribute('aria-invalid')).toBe('true')
  await waitFor(() => expect(document.activeElement).toBe(field))
}

const byId = (id: string) => () => document.getElementById(id) as HTMLElement
const byLabel = (label: string) => () => screen.getByLabelText(label)

describe('統括のひな形', () => {
  it.each([
    ['メッセージを作る', () => <TemplateMessageEditor id={null} visual={false} host={host()} />, '保存する', 'テンプレート名・本文', byId('te-name')],
    ['メッセージを編集', () => <TemplateMessageEditor id={null} visual={false} host={host({ initialMessage: { name: '', messageType: 'text', messageContent: '明日のご案内です' } })} />, '保存する', 'テンプレート名を', byId('te-name')],
    ['リッチメッセージを作る', () => <TemplateRichEditor host={host()} presentation="dialog" />, '保存する', 'テンプレート名・画像', byId('te-rich-name')],
    ['リッチメッセージを編集', () => <TemplateRichEditor host={host({ initialContent: content.rich_message })} presentation="dialog" />, '保存する', 'テンプレート名を', byId('te-rich-name')],
    ['リッチビデオを作る', () => <TemplateRichVideoEditor host={host()} />, '保存して配る', 'テンプレート名・動画', byId('rv-name')],
    ['リッチビデオを編集', () => <TemplateRichVideoEditor host={host({ initialContent: content.rich_video })} />, '保存して配る', 'テンプレート名を', byId('rv-name')],
    ['カルーセルを作る', () => <Carousel host={host()} />, '保存する', 'テンプレート名・カード 1 の本文', () => screen.getByPlaceholderText('例：夏の定番5点')],
    ['カルーセルを編集', () => <Carousel host={host({ initialContent: content.carousel })} />, '保存する', 'テンプレート名を', () => screen.getByPlaceholderText('例：夏の定番5点')],
    ['質問を作る', () => <QuestionNewV8 host={host()} />, '保存する', 'テンプレート名・質問文', byLabel('テンプレート名')],
    ['質問を編集', () => <QuestionNewV8 host={host({ initialContent: content.question })} />, '保存する', 'テンプレート名を', byLabel('テンプレート名')],
    ['クーポンを作る', () => <TemplateAssetEditor kind="coupon" host={host()} />, '保存する', 'テンプレート名', byLabel('テンプレート名')],
    ['クーポンを編集', () => <TemplateAssetEditor kind="coupon" host={host({ initialContent: content.coupon })} />, '保存する', 'テンプレート名を', byLabel('テンプレート名')],
    ['リサーチを作る', () => <TemplateAssetEditor kind="research" host={host()} />, '保存する', 'テンプレート名', byLabel('テンプレート名')],
    ['リサーチを編集', () => <TemplateAssetEditor kind="research" host={host({ initialContent: content.research })} />, '保存する', 'テンプレート名', byLabel('テンプレート名')],
  ])('統括の%s：必須が空でも押せ、押すと保存せずに「保存できません」と赤枠を出して最初の欄へ移る', async (_screen, ui, label, firstMissing, nameField) => {
    render(ui())
    /* 窓で開く画面は、開いた直後の最初の焦点が落ち着いてから押す（利用者が押すのは開いた後）。 */
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
    await pressAndCheck(label, firstMissing, nameField)
  })
})

describe('一斉配信の吹き出しの引き出し', () => {
  const insert = /この吹き出しに入れる/
  it('店の一斉配信：リッチメッセージの画像が空でも［この吹き出しに入れる］を押せ、押すと入れずに画像の欄を赤くして移る', async () => {
    render(<TemplateRichEditor host={host({ composer: { index: 0, accountId: 'a-1' } })} />)
    const button = screen.getByRole('button', { name: insert }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    await act(async () => { fireEvent.click(button) })
    expect(state.onSave).not.toHaveBeenCalled()
    expect(missingLine()?.textContent).toBe('保存できません。画像を入れてください。')
    const image = screen.getByRole('group', { name: '画像を追加' })
    expect(image.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(image.closest('[aria-required]')?.contains(document.activeElement)).toBe(true))
  })
  it('店の一斉配信：カルーセルの本文が空でも押せ、押すと入れずに本文を赤くして移る', async () => {
    render(<Carousel host={host({ composer: { index: 1, accountId: 'a-1' } })} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: insert })) })
    expect(state.onSave).not.toHaveBeenCalled()
    expect(missingLine()?.textContent).toBe('保存できません。カード 1 の本文を入れてください。')
    const text = screen.getByLabelText(/本文（/)
    expect(text.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(text))
  })
  it('店の一斉配信：リッチビデオの必須が空でも押せ、押すと入れずに名前を赤くして移る', async () => {
    render(<TemplateRichVideoEditor host={host({ composer: { index: 0, accountId: 'a-1' } })} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: insert })) })
    expect(state.onSave).not.toHaveBeenCalled(); expect(state.create).not.toHaveBeenCalled()
    expect(missingLine()?.textContent).toMatch(/^保存できません。テンプレート名・動画/)
    const name = document.getElementById('rv-name') as HTMLElement
    expect(name.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(name))
  })
  it('統括の一斉配信：リッチメッセージの画像が空でも押せ、押すと入れずに画像の欄を赤くして移る', async () => {
    render(<TemplateRichEditor host={host({ composer: { index: 0, accountId: null } })} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: insert })) })
    expect(state.onSave).not.toHaveBeenCalled()
    expect(missingLine()?.textContent).toBe('保存できません。画像を入れてください。')
    const image = screen.getByRole('group', { name: '画像を追加' })
    expect(image.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(image.closest('[aria-required]')?.contains(document.activeElement)).toBe(true))
  })
})
