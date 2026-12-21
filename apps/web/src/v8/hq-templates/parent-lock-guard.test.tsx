// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    tab: 'tags' as 'tags' | 'fields' | 'marks',
    calls: Object.fromEntries(
      ['context', 'list', 'listByKind', 'kindCounts', 'accounts', 'get', 'create', 'update', 'remove', 'duplicate', 'preflight', 'distribute', 'result', 'messageReferences', 'folderList', 'deleteImage', 'uploadRichMessageImage', 'uploadImage', 'listStats', 'versions', 'receivedVersions', 'compareVersions', 'restoreVersion'].map((key) => [key, vi.fn()]),
    ),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/form-submissions',
}))
vi.mock('@/lib/staff-role', () => ({ useTenantWideAccess: () => true, useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [], selectedAccountId: null, selectedAccount: null, setSelectedAccountId: vi.fn(), loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/auto-replies/inline-action-list', () => ({
  useActionOptions: () => ({ tags: [], scenarios: [], templates: [], forms: [], reminders: [], richMenus: [] }),
}))
vi.mock('./attribute-tabs', async (original) => ({
  ...(await original<typeof import('./attribute-tabs')>()),
  useAttributeTab: () => ({ tab: fx.tab, select: vi.fn() }),
}))
vi.mock('./attributes', () => ({
  default: () => <div data-testid="hq-attributes">属性タブ</div>,
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: vi.fn(async () => ({ success: true, data: [] })) },
      lineAccountFolders: { ...actual.api.lineAccountFolders, list: vi.fn(async () => ({ success: true, data: { folders: [] } })) },
    },
  }
})
vi.mock('@/lib/hq-templates-api', async (original) => ({
  ...(await original<typeof import('@/lib/hq-templates-api')>()),
  TEMPLATE_TYPES: ['tag', 'template', 'rich_menu', 'form', 'scenario'],
  hqTemplatesApi: { ...fx.calls, folders: { list: fx.calls.folderList } },
}))

import { getPageAction } from '@/test-utils/page-action'
import { notifyListLocation } from '@/components/shared/list-url-state'
import HqTemplatesV8 from './console'
import type { FormDefinition, MessageTemplateDefinition } from '@/lib/hq-templates-api'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const researchDefinition = (name: string): MessageTemplateDefinition => ({
  schemaVersion: 1,
  template: {
    name,
    category: 'general',
    messageType: 'text',
    messageContent: name,
  },
  media: [],
  asset: {
    kind: 'research',
    payload: {
      description: '来店後アンケート',
      startsAt: null,
      endsAt: null,
      targetTagId: null,
      questions: [
        {
          text: '満足度を教えてください',
          format: 'single',
          required: true,
          choices: ['満足', 'ふつう'],
          choiceTapExtras: [{}, {}],
        },
      ],
      questionCount: 1,
      answerActions: [],
    },
  },
} as unknown as MessageTemplateDefinition)

const researchRowA = {
  id: 'res-1',
  name: 'リサーチA',
  description: '',
  template_type: 'template',
  folder_id: null,
  revision: 1,
  updated_at: '2026-10-31T00:00:00Z',
  content_summary: 'リサーチ',
  distributed_account_count: 0,
  distributed_account_names: [],
  distributed_account_more: 0,
}

const researchRowB = {
  ...researchRowA,
  id: 'res-2',
  name: 'リサーチB',
}

const messageDefinition: MessageTemplateDefinition = {
  schemaVersion: 1,
  template: {
    name: '挨拶メッセージ',
    category: 'general',
    messageType: 'text',
    messageContent: 'こんにちは',
  },
  media: [],
} as unknown as MessageTemplateDefinition

const messageRow = {
  ...researchRowA,
  id: 'msg-1',
  name: '挨拶メッセージ',
}

const formDefinition: FormDefinition = {
  schemaVersion: 1,
  form: {
    name: '来店アンケート',
    description: null,
    fields: [{ name: 'purpose', label: 'ご来店の目的', type: 'text', required: false }],
    layout: {
      version: 2,
      header: [],
      sections: [{ id: 's1', name: 'ご来店について', blocks: [{ id: 'b1', kind: 'input', type: 'text', name: 'purpose', label: 'ご来店の目的', required: false }] }],
      options: {},
    },
    on_submit_tag_id: null,
    on_submit_scenario_id: null,
    save_to_metadata: true,
  },
}
const formRow = {
  id: 'form-1',
  name: '来店アンケート',
  description: '',
  template_type: 'form',
  folder_id: null,
  revision: 3,
  updated_at: '2026-10-31T00:00:00Z',
  content_summary: '質問1',
  distributed_account_count: 0,
  distributed_account_names: [],
  distributed_account_more: 0,
}

beforeEach(() => {
  Object.values(fx.calls).forEach((mock) => mock.mockReset())
  fx.tab = 'tags'
  window.history.replaceState(null, '', '/hq/form-submissions')
  window.sessionStorage.clear()
  fx.calls.context.mockResolvedValue({ tenantId: 'tenant-a', actorId: 'owner' })
  fx.calls.list.mockResolvedValue([formRow])
  fx.calls.listByKind.mockResolvedValue([formRow])
  fx.calls.kindCounts.mockResolvedValue({ message: 0, carousel: 0, rich_message: 0, question: 0, coupon: 0, research: 0 })
  fx.calls.accounts.mockResolvedValue([])
  fx.calls.folderList.mockResolvedValue([])
  fx.calls.messageReferences.mockResolvedValue([])
  fx.calls.listStats.mockResolvedValue({ thisMonthSentCount: 0, outdatedTemplateCount: 0 })
  fx.calls.versions.mockResolvedValue([])
  fx.calls.receivedVersions.mockResolvedValue([])
  fx.calls.get.mockResolvedValue({ template: formRow, definition: formDefinition })
})

afterEach(() => {
  cleanup()
})

describe('HqTemplatesV8 親の早期 return 境界をまたぐ FormEditV8（host 保存）のロック保持', () => {
  it('統括フォームの保存通信中に HqTemplatesV8 の早期 return（type=tag & tab=fields）を挟んで再マウントされても update を2回呼ばない', async () => {
    const holdUpdate = deferred<{ template: typeof formRow; definition: FormDefinition }>()
    fx.calls.update.mockReturnValue(holdUpdate.promise)

    const view = render(<HqTemplatesV8 type="form" />)
    fireEvent.click((await screen.findByRole('link', { name: '来店アンケート' })).closest('tr')!)
    await screen.findByDisplayValue('来店アンケート')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    await waitFor(() => expect(fx.calls.update).toHaveBeenCalledTimes(1))

    // console.tsx:107 の早期 return を通して HqTemplatesBody / FormEditV8 をアンマウントし、再び form へ戻す
    fx.tab = 'fields'
    view.rerender(<HqTemplatesV8 type="tag" />)
    expect(screen.getByTestId('hq-attributes')).toBeTruthy()

    fx.tab = 'tags'
    view.rerender(<HqTemplatesV8 type="form" />)
    fireEvent.click((await screen.findByRole('link', { name: '来店アンケート' })).closest('tr')!)
    await screen.findByDisplayValue('来店アンケート')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    expect(fx.calls.update).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdate.resolve({ template: { ...formRow, revision: 4 }, definition: formDefinition })
      await Promise.resolve()
    })
  })

  it('統括リサーチの保存通信中（hostSave）に属性画面（type=tag & tab=fields の早期 return）へ移って同じリサーチへ戻り保存を押しても update を2回呼ばず、別のリサーチは保存できる', async () => {
    const holdUpdateA = deferred<{ template: typeof researchRowA; definition: MessageTemplateDefinition }>()
    fx.calls.list.mockResolvedValue([researchRowA, researchRowB])
    fx.calls.listByKind.mockResolvedValue([researchRowA, researchRowB])
    fx.calls.kindCounts.mockResolvedValue({ message: 0, carousel: 0, rich_message: 0, question: 0, coupon: 0, research: 2 })
    fx.calls.get.mockImplementation(async (id: string) =>
      id === 'res-2'
        ? { template: researchRowB, definition: researchDefinition('リサーチB') }
        : { template: researchRowA, definition: researchDefinition('リサーチA') },
    )
    fx.calls.update.mockImplementation((id: string) =>
      id === 'res-2'
        ? Promise.resolve({ template: { ...researchRowB, revision: 2 }, definition: researchDefinition('リサーチB') })
        : holdUpdateA.promise,
    )

    window.history.replaceState(null, '', '/hq/templates?item=res-1&mode=edit')
    notifyListLocation()
    const view = render(<HqTemplatesV8 type="template" />)
    await screen.findByDisplayValue('リサーチA')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    await waitFor(() => expect(fx.calls.update).toHaveBeenCalledTimes(1))

    // 属性画面（早期 return）へ移って HqTemplatesBody と TemplateAssetEditor を破棄
    fx.tab = 'fields'
    view.rerender(<HqTemplatesV8 type="tag" />)
    expect(screen.getByTestId('hq-attributes')).toBeTruthy()

    // 同じリサーチ（res-1）へ戻って再度保存を押しても update は 1 回のまま
    fx.tab = 'tags'
    window.history.replaceState(null, '', '/hq/templates?item=res-1&mode=edit')
    notifyListLocation()
    view.rerender(<HqTemplatesV8 type="template" />)
    await screen.findByDisplayValue('リサーチA')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    expect(fx.calls.update).toHaveBeenCalledTimes(1)

    // 別のリサーチ（res-2）は対象IDが異なるためロックされず保存できる
    fx.tab = 'fields'
    view.rerender(<HqTemplatesV8 type="tag" />)
    fx.tab = 'tags'
    window.history.replaceState(null, '', '/hq/templates?item=res-2&mode=edit')
    notifyListLocation()
    view.rerender(<HqTemplatesV8 type="template" />)
    await screen.findByDisplayValue('リサーチB')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    await waitFor(() => expect(fx.calls.update).toHaveBeenCalledTimes(2))
    expect(fx.calls.update.mock.calls.map((c) => c[0])).toEqual(['res-1', 'res-2'])

    await act(async () => {
      holdUpdateA.resolve({ template: { ...researchRowA, revision: 2 }, definition: researchDefinition('リサーチA') })
      await Promise.resolve()
    })
  })

  it('統括テキストメッセージの保存通信中に属性画面（早期 return）へ移って同じメッセージへ戻り保存を押しても update を2回呼ばない', async () => {
    const holdUpdate = deferred<{ template: typeof messageRow; definition: MessageTemplateDefinition }>()
    fx.calls.list.mockResolvedValue([messageRow])
    fx.calls.listByKind.mockResolvedValue([messageRow])
    fx.calls.kindCounts.mockResolvedValue({ message: 1, carousel: 0, rich_message: 0, question: 0, coupon: 0, research: 0 })
    fx.calls.get.mockResolvedValue({ template: messageRow, definition: messageDefinition })
    fx.calls.update.mockReturnValue(holdUpdate.promise)

    window.history.replaceState(null, '', '/hq/templates?item=msg-1&mode=edit')
    notifyListLocation()
    const view = render(<HqTemplatesV8 type="template" />)
    await screen.findByDisplayValue('挨拶メッセージ')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    await waitFor(() => expect(fx.calls.update).toHaveBeenCalledTimes(1))

    fx.tab = 'fields'
    view.rerender(<HqTemplatesV8 type="tag" />)
    expect(screen.getByTestId('hq-attributes')).toBeTruthy()

    fx.tab = 'tags'
    window.history.replaceState(null, '', '/hq/templates?item=msg-1&mode=edit')
    notifyListLocation()
    view.rerender(<HqTemplatesV8 type="template" />)
    await screen.findByDisplayValue('挨拶メッセージ')
    fireEvent.click(getPageAction({ name: '下書きを保存' }))
    expect(fx.calls.update).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdate.resolve({ template: { ...messageRow, revision: 2 }, definition: messageDefinition })
      await Promise.resolve()
    })
  })

  it('couponOnly（統括クーポン）の版復元は親ロック hostLocks.ops を触らず base と同じ動きにし、通常テンプレート側の版復元ロックは維持する', async () => {
    const couponRow = { ...researchRowA, id: 'cp-1', name: '秋クーポン', content_summary: 'クーポン' }
    const couponDef = {
      schemaVersion: 1,
      template: { name: '秋クーポン', category: 'general', messageType: 'text', messageContent: '秋クーポン' },
      media: [],
      asset: { kind: 'coupon', payload: { title: '秋クーポン', couponType: 'gift' } },
    } as unknown as MessageTemplateDefinition
    const versionRows = [
      { id: 'v3', version: 3, created_by: 's', creator_name: '担当', created_at: '2026-08-21T09:02:00Z', is_draft: true, is_current: true },
      { id: 'v2', version: 2, created_by: 's', creator_name: '担当', created_at: '2026-08-20T09:02:00Z', is_draft: false, is_current: false },
      { id: 'v1', version: 1, created_by: 's', creator_name: '担当', created_at: '2026-08-19T09:02:00Z', is_draft: false, is_current: false },
    ]
    const holdCouponRestore = deferred<{ template: typeof couponRow; definition: MessageTemplateDefinition }>()
    fx.calls.list.mockResolvedValue([couponRow])
    fx.calls.listByKind.mockResolvedValue([couponRow])
    fx.calls.kindCounts.mockResolvedValue({ message: 0, carousel: 0, rich_message: 0, question: 0, coupon: 1, research: 0 })
    fx.calls.get.mockResolvedValue({ template: couponRow, definition: couponDef })
    fx.calls.versions.mockResolvedValue(versionRows)
    fx.calls.restoreVersion.mockReturnValue(holdCouponRestore.promise)

    window.history.replaceState(null, '', '/hq/coupons?item=cp-1')
    notifyListLocation()
    const view = render(<HqTemplatesV8 type="template" couponOnly />)
    const region1 = await screen.findByRole('region', { name: '版の履歴' })
    fireEvent.click(await within(region1).findByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'この版に戻す' }))
    await waitFor(() => expect(fx.calls.restoreVersion).toHaveBeenCalledTimes(1))

    // 早期 return で一度破棄して同じ couponOnly 詳細へ戻したとき、親ロック hostLocks.ops に邪魔されず base と同じく restoreVersion が呼ばれる
    fx.tab = 'fields'
    view.rerender(<HqTemplatesV8 type="tag" />)
    expect(screen.getByTestId('hq-attributes')).toBeTruthy()

    fx.tab = 'tags'
    window.history.replaceState(null, '', '/hq/coupons?item=cp-1')
    notifyListLocation()
    view.rerender(<HqTemplatesV8 type="template" couponOnly />)
    const region2 = await screen.findByRole('region', { name: '版の履歴' })
    fireEvent.click(await within(region2).findByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'この版に戻す' }))
    await waitFor(() => expect(fx.calls.restoreVersion).toHaveBeenCalledTimes(2))

    await act(async () => {
      holdCouponRestore.resolve({ template: { ...couponRow, revision: 4 }, definition: couponDef })
      await Promise.resolve()
    })
    cleanup()

    // 一方、通常テンプレート（couponOnly でない時）の版復元は親ロック hostLocks.ops で二重送信を防ぐ
    const holdMsgRestore = deferred<{ template: typeof messageRow; definition: MessageTemplateDefinition }>()
    fx.calls.list.mockResolvedValue([messageRow])
    fx.calls.listByKind.mockResolvedValue([messageRow])
    fx.calls.kindCounts.mockResolvedValue({ message: 1, carousel: 0, rich_message: 0, question: 0, coupon: 0, research: 0 })
    fx.calls.get.mockResolvedValue({ template: messageRow, definition: messageDefinition })
    fx.calls.versions.mockResolvedValue(versionRows)
    fx.calls.restoreVersion.mockReset()
    fx.calls.restoreVersion.mockReturnValue(holdMsgRestore.promise)

    window.history.replaceState(null, '', '/hq/templates?item=msg-1')
    notifyListLocation()
    const msgView = render(<HqTemplatesV8 type="template" />)
    const msgRegion1 = await screen.findByRole('region', { name: '版の履歴' })
    fireEvent.click(await within(msgRegion1).findByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'この版に戻す' }))
    await waitFor(() => expect(fx.calls.restoreVersion).toHaveBeenCalledTimes(1))

    fx.tab = 'fields'
    msgView.rerender(<HqTemplatesV8 type="tag" />)
    fx.tab = 'tags'
    window.history.replaceState(null, '', '/hq/templates?item=msg-1')
    notifyListLocation()
    msgView.rerender(<HqTemplatesV8 type="template" />)
    const msgRegion2 = await screen.findByRole('region', { name: '版の履歴' })
    fireEvent.click(await within(msgRegion2).findByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'この版に戻す' }))
    expect(fx.calls.restoreVersion).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdMsgRestore.resolve({ template: { ...messageRow, revision: 3 }, definition: messageDefinition })
      await Promise.resolve()
    })
  })
})
