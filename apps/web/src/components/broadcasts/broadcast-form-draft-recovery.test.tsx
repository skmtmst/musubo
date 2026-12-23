// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setTextControlValue } from '@/test-utils/text-control'
import { ApiError } from '@/lib/api'

const createApi = vi.hoisted(() => vi.fn())
const updateApi = vi.hoisted(() => vi.fn())
const onStepChange = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const emptyList = async () => ({ success: true, data: [] })
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        create: createApi,
        update: updateApi,
        list: async () => ({ success: true, data: [] }),
        preflight: async () => ({ success: true, data: { audienceCount: 5 } }),
        previewCount: async () => ({ success: true, data: { count: 5 } }),
      },
      folders: { list: emptyList },
      scenarios: { list: emptyList },
      commonVars: { list: emptyList },
      friendFields: { list: emptyList },
      broadcastMessageAssets: { list: emptyList, upload: emptyList },
      templates: { list: emptyList },
      commonActions: { resources: async () => ({ success: true, data: [] }) },
      accountSettings: { getTestRecipients: async () => ({ success: true, data: [] }) },
    },
  }
})

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/broadcasts/new',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

import BroadcastForm from './broadcast-form'
import type { BroadcastStepKey } from './broadcast-steps'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
  })
}

async function renderStep(step: BroadcastStepKey) {
  await act(async () => {
    root.render(
      <BroadcastForm
        tags={[]}
        onSuccess={() => {}}
        onCancel={() => {}}
        currentStep={step}
        onStepChange={onStepChange}
      />,
    )
  })
  await flush()
}

function saveDraftButton(): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (item) => (item.textContent ?? '').includes('下書きを保存する') && !item.disabled,
  )
  if (!button) throw new Error('下書きを保存するボタンがありません')
  return button
}

function dangerBannerText(): string | null {
  const notices = [...container.querySelectorAll('[role="alert"]')]
    .filter((el) => !el.closest('.hidden') && (el.textContent ?? '').includes('保存できません'))
  return notices[0]?.textContent?.trim() ?? null
}

beforeEach(() => {
  createApi.mockReset().mockResolvedValue({ success: true, data: { id: 'bc-1', version: 1 } })
  updateApi.mockReset().mockResolvedValue({ success: true, data: { id: 'bc-1', version: 2 } })
  onStepChange.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  vi.clearAllMocks()
})

describe('一斉配信「詳しく作る」：前の段のエラー残留とステップ5の下書き保存', () => {
  it('メッセージ空のエラーは本文を入力して直せば消え、ステップ5でも残らず下書き保存できる', async () => {
    await renderStep('basic')
    const titleInput = container.querySelector<HTMLInputElement>('input[placeholder="例：8月キャンペーンのお知らせ"]')!
    await act(async () => { setTextControlValue(titleInput, '週末ランチ案内') })
    await flush()

    // ステップ3（メッセージ）で本文が空のまま「下書きを保存する」
    await renderStep('message')
    await act(async () => { saveDraftButton().click() })
    await flush()
    expect(dangerBannerText()).toContain('保存できません')

    // 本文を入力して修正する → 帯のエラーが消えること
    const bodyInput = container.querySelector<HTMLElement>('[role="textbox"][placeholder="テキストを入力"], textarea[placeholder="テキストを入力"]')!
    await act(async () => {
      if (bodyInput instanceof HTMLTextAreaElement || bodyInput instanceof HTMLInputElement) {
        setTextControlValue(bodyInput, '週末ランチ限定メニューのご案内です！')
      } else {
        bodyInput.textContent = '週末ランチ限定メニューのご案内です！'
        bodyInput.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await flush()
    expect(dangerBannerText()).toBeNull()

    // ステップ5（最終確認）でもエラーは残らず、下書きを保存できること
    await renderStep('confirm')
    expect(dangerBannerText()).toBeNull()
    await act(async () => { saveDraftButton().click() })
    await flush()
    expect(createApi).toHaveBeenCalledTimes(1)
  })

  it('ステップ5でメッセージ未入力のまま下書き保存しようとすると理由と「メッセージを作成へ移動」が出る', async () => {
    await renderStep('basic')
    const titleInput = container.querySelector<HTMLInputElement>('input[placeholder="例：8月キャンペーンのお知らせ"]')!
    await act(async () => { setTextControlValue(titleInput, '週末ランチ案内') })
    await flush()

    await renderStep('confirm')
    await act(async () => { saveDraftButton().click() })
    await flush()

    expect(dangerBannerText()).toContain('保存できません')
    const moveBtn = [...container.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('メッセージへ移動'))
    expect(moveBtn).toBeTruthy()
    await act(async () => { moveBtn!.click() })
    expect(onStepChange).toHaveBeenCalledWith('message')
  })

  it('ステップ5でサーバーが項目エラー付き400を返しても無言にならず理由が表示される', async () => {
    createApi.mockRejectedValueOnce(new ApiError(400, 'タイトルを確認してください', 'VALIDATION_ERROR', { fields: { title: '配信名を確認してください' } }))
    await renderStep('basic')
    const titleInput = container.querySelector<HTMLInputElement>('input[placeholder="例：8月キャンペーンのお知らせ"]')!
    await act(async () => { setTextControlValue(titleInput, '週末ランチ案内') })
    await flush()

    await renderStep('message')
    const bodyInput = container.querySelector<HTMLElement>('[role="textbox"][placeholder="テキストを入力"], textarea[placeholder="テキストを入力"]')!
    await act(async () => {
      if (bodyInput instanceof HTMLTextAreaElement || bodyInput instanceof HTMLInputElement) {
        setTextControlValue(bodyInput, '本文あり')
      } else {
        bodyInput.textContent = '本文あり'
        bodyInput.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await flush()

    await renderStep('confirm')
    await act(async () => { saveDraftButton().click() })
    await flush()

    const visibleAlerts = [...container.querySelectorAll('[role="alert"]')].filter((el) => !el.closest('.hidden')).map((el) => el.textContent ?? '')
    expect(visibleAlerts.some((text) => text.includes('タイトルを確認してください') || text.includes('配信名を確認してください'))).toBe(true)
  })
})
