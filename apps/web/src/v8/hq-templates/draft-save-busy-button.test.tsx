// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const state = vi.hoisted(() => ({
  onSave: vi.fn(),
  onSaveDraft: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/templates',
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'a-1',
    selectedAccount: { id: 'a-1', name: '店' },
    accounts: [{ id: 'a-1', name: '店' }],
    loading: false,
  }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/auto-replies/inline-action-list', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useActionOptions: () => ({
    tags: [],
    fields: [],
    marks: [],
    scenarios: [],
    vars: [],
    templates: [],
    reminders: [],
    events: [],
    notificationRules: [],
  }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      templates: { ...actual.api.templates, create: vi.fn(), update: vi.fn(), get: vi.fn() },
      broadcastMessageAssets: {
        ...actual.api.broadcastMessageAssets,
        create: vi.fn(),
        folders: { list: async () => ({ success: true, data: [] }) },
      },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
      friendFields: { list: async () => ({ success: true, data: [] }) },
      commonVars: { list: async () => ({ success: true, data: [] }) },
    },
  }
})

import TemplateMessageEditor from '../template-edit/message'
import TemplateRichEditor from '../template-edit/rich'
import TemplateRichVideoEditor from '../template-edit/rich-video'
import TemplateAssetEditor from '../template-edit/asset'
import CarouselV8 from '../templates/carousel'
import QuestionNewV8 from '../templates/question-new'
import FormEditV8 from '../form-edit/edit'
import HqTagEditorV8 from './tag-editor'
import { HqRichMenuFooterActions } from '../rich-menus/new/create-host-footer'
import type { TemplateEditHost, TemplateHostContent } from '../template-edit/host'
import type { TagDefinition } from '@/lib/hq-templates-api'

function deferred<T = boolean>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const sampleVideo = {
  video: {
    originalContentUrl: 'https://worker.example/v.mp4',
    previewImageUrl: 'https://worker.example/p.jpg',
    area: { x: 0, y: 0, width: 1040, height: 520 },
  },
  baseUrl: 'https://worker.example/map',
  altText: '動画が届きました',
  baseSize: { width: 1040, height: 520 },
  actions: [],
}

const validHostContent: Record<string, TemplateHostContent> = {
  rich_message: {
    kind: 'rich_message',
    name: '夏フェア告知',
    payload: {
      baseUrl: 'https://worker.example/rich',
      baseSize: { width: 1040, height: 1040 },
      shape: '1',
      tapAreas: [{ label: 'A', x: 0, y: 0, width: 100, height: 100, actionType: 'none' }],
    },
    media: [{ id: 'm-1', kind: 'image', r2Key: 'hq/rich/1040', publicUrl: 'https://worker.example/rich/1040' }],
  },
  rich_video: {
    kind: 'rich_video',
    name: '新メニュー動画',
    messageContent: JSON.stringify(sampleVideo),
    media: [
      { id: 'v-1', kind: 'video', r2Key: 'hq/video.mp4', publicUrl: 'https://worker.example/v.mp4' },
      { id: 'p-1', kind: 'image', r2Key: 'hq/preview.jpg', publicUrl: 'https://worker.example/p.jpg' },
    ],
  },
  carousel: {
    kind: 'carousel',
    name: 'おすすめ商品',
    messageContent: JSON.stringify([{ title: '1枚目', text: '本文です', actions: [] }]),
    tapLimitMode: 'none',
    tapLimitText: null,
  },
  question: {
    kind: 'question',
    name: '来店アンケート',
    question: { text: 'ご来店経験はありますか', tapMode: 'single', choices: [{ key: 'yes', label: 'はい', behavior: 'none' }] },
    messageContent: 'ご来店経験はありますか',
  },
  coupon: {
    kind: 'coupon',
    name: '夏の割引券',
    payload: {
      title: '夏の割引券',
      startsAt: '2026-07-01T00:00',
      endsAt: '2026-08-01T00:00',
      instructions: '会計時にご提示ください',
      couponType: 'free',
    },
  },
  research: {
    kind: 'research',
    name: '満足度リサーチ',
    payload: {
      description: '3問のアンケート',
      questions: [{ text: '満足度はいかがですか', format: 'single', required: true, choices: ['良い', '普通'] }],
    },
  },
}

function findFooterButtons(primaryText: RegExp) {
  const buttons = screen.getAllByRole('button').filter((button) => !button.closest('[role="dialog"]'))
  const draft = buttons.find(
    (button) => button.getAttribute('data-variant') === 'secondary' && /^(下書きを保存|保存中…)$/.test(button.textContent?.trim() ?? ''),
  ) as HTMLButtonElement | undefined
  const primary = buttons.find(
    (button) => button.getAttribute('data-variant') === 'primary' && primaryText.test(button.textContent?.trim() ?? ''),
  ) as HTMLButtonElement | undefined
  if (!draft || !primary) throw new Error('フッターの保存ボタンが見つかりません')
  return { draft, primary }
}

beforeEach(() => {
  document.documentElement.setAttribute('data-theme', 'v8')
  verifiedStaffRole('owner')
  state.onSave.mockReset()
  state.onSaveDraft.mockReset()
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  document.documentElement.removeAttribute('data-theme')
  vi.clearAllMocks()
})

describe('統括テンプレートの「下書きを保存」通信中の表示位置', () => {
  it.each([
    [
      'メッセージ',
      (host: TemplateEditHost) => (
        <TemplateMessageEditor
          id={null}
          visual={false}
          host={{ ...host, primaryLabel: '保存する', initialMessage: { name: '予約案内', messageType: 'text', messageContent: '明日のご案内です' } }}
        />
      ),
    ],
    [
      'リッチメッセージ',
      (host: TemplateEditHost) => <TemplateRichEditor host={{ ...host, primaryLabel: '保存する', initialContent: validHostContent.rich_message }} />,
    ],
    [
      'リッチビデオ',
      (host: TemplateEditHost) => <TemplateRichVideoEditor host={{ ...host, primaryLabel: '保存する', initialContent: validHostContent.rich_video }} />,
    ],
    [
      'カルーセル',
      (host: TemplateEditHost) => <CarouselV8 host={{ ...host, primaryLabel: '保存する', initialContent: validHostContent.carousel }} />,
    ],
    [
      '質問',
      (host: TemplateEditHost) => <QuestionNewV8 host={{ ...host, primaryLabel: '保存する', initialContent: validHostContent.question }} />,
    ],
    [
      'クーポン',
      (host: TemplateEditHost) => <TemplateAssetEditor kind="coupon" host={{ ...host, primaryLabel: '保存する', initialContent: validHostContent.coupon }} />,
    ],
    [
      'リサーチ',
      (host: TemplateEditHost) => <TemplateAssetEditor kind="research" host={{ ...host, primaryLabel: '保存する', initialContent: validHostContent.research }} />,
    ],
  ] as const)('%s：「下書きを保存」を押した通信中は押したボタンだけに「保存中…」が出て、隣の「保存する」には出ない', async (_label, renderEditor) => {
    const pending = deferred<boolean>()
    let hostBusy = false
    let hostMode: 'draft' | 'publish' | null = null
    const host = { rerender: () => {} }

    const makeHost = (): TemplateEditHost => ({
      description: '統括のひな形',
      folders: [],
      folder: '',
      onFolderChange: vi.fn(),
      busy: hostBusy,
      savingMode: hostMode,
      onCancel: vi.fn(),
      onSave: async (_content, distribute) => {
        hostBusy = true
        hostMode = distribute ? 'publish' : 'draft'
        host.rerender()
        const result = await pending.promise
        hostBusy = false
        hostMode = null
        host.rerender()
        return result
      },
    })

    const view = render(renderEditor(makeHost()))
    host.rerender = () => view.rerender(renderEditor(makeHost()))

    const initial = findFooterButtons(/^(保存する|保存中…)$/)
    await act(async () => {
      fireEvent.click(initial.draft)
    })

    const duringDraft = findFooterButtons(/^(保存する|保存中…)$/)
    expect(duringDraft.draft.getAttribute('aria-busy')).toBe('true')
    expect(duringDraft.draft.textContent).toContain('保存中…')
    expect(duringDraft.primary.getAttribute('aria-busy')).toBeNull()
    expect(duringDraft.primary.textContent).toContain('保存する')
    expect(duringDraft.primary.disabled).toBe(true)

    await act(async () => {
      pending.resolve(true)
    })

    await waitFor(() => expect(findFooterButtons(/^(保存する|保存中…)$/).draft.getAttribute('aria-busy')).toBeNull())
  })

  it('統括のタグひな形：「下書きを保存」の通信中は押したボタンだけに「保存中…」が出て、隣の「保存する」には出ない', async () => {
    const pending = deferred<void>()
    const definition: TagDefinition = {
      schemaVersion: 1,
      folders: [],
      tag: {
        name: 'VIP会員',
        folderId: null,
        isStarred: false,
        linkedEnabled: false,
        reapplyPolicy: 'first_only',
        mileage: { self: 0, referrer: 0, multiplier: null, priority: 0 },
        actions: [],
      },
    }

    render(
      <HqTagEditorV8
        definition={definition}
        editing={false}
        saving={false}
        onCancel={vi.fn()}
        onSave={vi.fn(async () => undefined)}
        onSaveDraft={vi.fn(() => pending.promise)}
      />,
    )

    const draftBtn = screen.getByRole('button', { name: '下書きを保存' })
    await act(async () => {
      fireEvent.click(draftBtn)
    })

    const buttons = screen.getAllByRole('button')
    const busyDraft = buttons.find((b) => b.getAttribute('aria-busy') === 'true') as HTMLButtonElement
    const neighborSave = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
    expect(busyDraft).toBeTruthy()
    expect(busyDraft.textContent).toContain('保存中…')
    expect(neighborSave.getAttribute('aria-busy')).toBeNull()
    expect(neighborSave.disabled).toBe(true)

    await act(async () => {
      pending.resolve()
    })
  })

  it('統括の回答フォームひな形とリッチメニューひな形：「下書きを保存」の通信中は押したボタンだけに「保存中…」が出る', async () => {
    const pendingForm = deferred<boolean>()
    const formView = render(
      <FormEditV8
        host={{
          targetId: 'new',
          backHref: '/hq/form-submissions',
          initial: {
            name: '来店アンケート',
            description: '',
            layout: {
              version: 2,
              header: [],
              sections: [{ id: 's1', name: '', blocks: [{ id: 'b1', kind: 'input', type: 'text', name: 'q1', label: 'お名前', required: false }] }],
              options: {},
            },
            onSubmitTagId: null,
          },
          refs: { tags: [], friendFields: [], scenarios: [], reminders: [], templates: [] },
          accountName: '公式アカウント',
          statusLine: '未配布',
          distributedLine: '0件',
          busy: false,
          onSave: () => pendingForm.promise,
          onCancel: vi.fn(),
        }}
      />,
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    })

    const formPrimary = screen.getByRole('button', { name: '保存して配る' }) as HTMLButtonElement
    expect(formPrimary.getAttribute('aria-busy')).toBeNull()
    expect(formPrimary.disabled).toBe(true)
    expect(screen.getByRole('button', { name: '保存中…' }).getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      pendingForm.resolve(true)
    })
    formView.unmount()

    render(
      <HqRichMenuFooterActions
        host={{
          backHref: '/hq/rich-menus',
          onCancel: vi.fn(),
          canOperate: true,
          folders: [],
          references: { tags: [], templates: [], forms: [] },
          uploadImage: vi.fn(),
          imageUrl: (key) => key,
          distribute: null,
          selectedCount: 2,
          selectedIds: ['a1', 'a2'],
          friendTotal: 10,
          busy: true,
          savingMode: 'draft',
          onSave: vi.fn(),
        }}
        publishStep
        busy
        saving={false}
        sizeKnown
        nextText=""
        onSave={vi.fn()}
        onNext={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: '保存中…' }).getAttribute('aria-busy')).toBe('true')
    const distributeBtn = screen.getByRole('button', { name: /2 アカウントへ配る/ }) as HTMLButtonElement
    expect(distributeBtn.getAttribute('aria-busy')).toBeNull()
    expect(distributeBtn.disabled).toBe(true)
  })
})
