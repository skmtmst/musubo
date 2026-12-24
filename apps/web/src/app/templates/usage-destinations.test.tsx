// @vitest-environment happy-dom
/*
 * #891 N-135/N-142/N-143: 使用先の数と個別遷移。
 *
 * - 使用先の各行が「一覧画面」ではなく、その設定の編集・詳細画面へ行く
 * - 使用中テンプレートの差し替え窓は、使用先の1件目だけでなく全行が
 *   個別に開ける（一括変更させない・させられない）
 * - 質問テンプレートの使用数は「シナリオ N通」と誤表示しない
 * - 0件・1件・複数件を直接試験する
 */
import React from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const identity = vi.hoisted(() => ({ role: 'owner' as string | null }))
const templateGet = vi.hoisted(() => vi.fn())
const searchParams = vi.hoisted(() => ({ value: new URLSearchParams() }))

const TEMPLATES = [
  {
    id: 'tpl-1', name: '来店お礼', category: 'general', messageType: 'text',
    messageContent: 'ご来店ありがとうございました。', folderId: null, question: null,
    usageCount: 3, updatedAt: '2026-09-01T00:00:00.000Z', createdAt: '2026-09-01T00:00:00.000Z',
  },
]

const USED_BY = {
  autoReplies: [
    { id: 'ar-1', keyword: '予約', matchType: 'exact', lineAccountId: 'account-a' },
  ],
  automations: [
    { id: 'au-1', name: '予約後フォロー', eventType: 'booking' },
  ],
  scenarioSteps: [
    { scenarioId: 'sc-1', scenarioName: '来店後', stepId: 'ss-1', stepOrder: 2 },
  ],
  reminderSteps: [
    { reminderId: 're-1', reminderName: '前日案内', stepId: 'rs-1' },
  ],
  richMenuAreas: [
    { groupId: 'rg-1', groupName: '基本', pageName: '表', areaId: 'ra-1', label: '予約' },
  ],
  trackedLinks: [
    { id: 'tl-1', name: '広告A' },
  ],
}

const EMPTY_USED_BY = {
  autoReplies: [], automations: [], scenarioSteps: [],
  reminderSteps: [], richMenuAreas: [], trackedLinks: [],
}

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts: [], loading: false }),
}))

vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  fetchApi: vi.fn(async (path: string, init?: RequestInit) => {
    if (path !== '/api/line-accounts/account-a/senders' || init?.method && init.method !== 'GET') throw new Error(`Unexpected API request: ${path}`)
    return { success: true, data: [] }
  }),
  api: {
    staff: { me: async () => ({ success: true, data: { role: identity.role } }) },
    templates: {
      list: () => Promise.resolve({ success: true, data: TEMPLATES }),
      get: templateGet,
      usages: () => Promise.resolve({ success: true, data: USED_BY }),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      publish: vi.fn(),
    },
    broadcastMessageAssets: { list: () => Promise.resolve({ success: true, data: [] }), counts: () => Promise.resolve({ success: true, data: { card_message: 0, rich_message: 0, coupon: 0, research: 0 } }) },
    folders: {
      list: () => Promise.resolve({ success: true, data: [] }),
      update: vi.fn(),
      delete: vi.fn(),
    },
    friendFields: { list: () => Promise.resolve({ success: true, data: [] }) },
    commonVars: { list: () => Promise.resolve({ success: true, data: [] }) },
    tags: { list: () => Promise.resolve({ success: true, data: [] }) },
    supportMarks: { list: () => Promise.resolve({ success: true, data: [] }) },
    scenarios: { list: () => Promise.resolve({ success: true, data: [] }) },
    // 編集画面の差し込み口が読む機能のオン／オフ。全部 on に固定する。
    featureSettings: {
      visibility: () => Promise.resolve({
        success: true,
        data: { features: { friend_fields: true, common_vars: true } },
      }),
    },
  },
}))

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({
    push: () => {}, replace: () => {}, refresh: () => {},
    back: () => {}, forward: () => {}, prefetch: () => {},
  }),
  useSearchParams: () => searchParams.value,
  usePathname: () => '/templates',
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))

import TemplatesPage from './page'
import TemplateDetailPage from './detail/page'
import QuestionTemplatePage from './questions/new/page'
import TemplateEditPage from './edit/page'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function stubRole(role: string | null) {
  identity.role = role
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'lh_staff_role' ? role : null),
    setItem: () => {},
    removeItem: () => {},
  })
}

function stubTemplateGet(usedBy = USED_BY, question: unknown = null, publishedVersion = 1) {
  templateGet.mockImplementation((id: string) => Promise.resolve({
    success: true,
    data: {
      ...(TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0]),
      usedBy,
      question,
      hasDraft: true, publishedVersion, publishedAt: '2026-09-01T00:00:00.000Z',
      draftVersion: 2, carouselActions: null, carouselTapLimitMode: 'none',
      carouselTapLimitText: null, questionStatus: 'draft',
    },
  }))
}

beforeEach(() => {
  window.history.replaceState(null, '', '/templates')
  searchParams.value = new URLSearchParams()
  templateGet.mockReset()
  stubRole('owner')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function renderDetailAndWait(usedBy = USED_BY) {
  stubTemplateGet(usedBy)
  searchParams.value = new URLSearchParams('id=tpl-1')
  render(<TemplateDetailPage />)
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
  await screen.findByRole('heading', { name: '使っている所' })
  const more = screen.queryByRole('button', { name: /^ほか \d+ か所を見る$/ })
  if (more) fireEvent.click(more)
}

describe('テンプレート詳細の使用先リンク (#891 N-143)', () => {
  test('使用先の各行が個別の編集・詳細画面へ行く', async () => {
    await renderDetailAndWait()

    const hrefs = screen.getAllByText('使用画面へ').map((el) => el.closest('a')?.getAttribute('href'))
    expect(hrefs).toEqual([
      '/auto-replies/edit?id=ar-1',
      '/scenarios/detail?id=sc-1',
      '/reminders/edit?id=re-1',
      '/rich-menus/edit?id=rg-1',
      '/inflow-links/detail?id=tl-1',
    ])
    // 旧形式オートメーションは開ける画面が無い。リンクを出さず理由を示す
    expect(screen.getByText('予約後フォロー').closest('[title="旧形式・開ける画面がありません"]')?.getAttribute('title')).toContain('開ける画面がありません')
    expect(screen.getByText('オートメーション')).toBeTruthy()
    expect(screen.getByText('予約後フォロー')).toBeTruthy()
  })

  test('使用先が0件なら「どこからも呼ばれていません」と出る', async () => {
    await renderDetailAndWait(EMPTY_USED_BY)

    expect(screen.getByText('どこからも呼ばれていません。使われると、ここに並びます。')).toBeTruthy()
    expect(screen.queryByText('開く')).toBeNull()
  })

  test('R347: 旧版に固定された送信待ちの登録は版と状態を出して個別に開ける', async () => {
    await renderDetailAndWait({
      ...EMPTY_USED_BY,
      reminderEnrollments: [
        {
          enrollmentId: 'fr-1', reminderId: 're-1', reminderName: '前日案内',
          versionNumber: 1, enrollmentStatus: 'active', targetDate: '2026-10-05',
        },
      ],
    })

    expect(screen.getByText('前日案内')).toBeTruthy()
    expect(screen.getByText('版1で固定')).toBeTruthy()
    expect(screen.getByText('送信待ち')).toBeTruthy()
    const hrefs = screen.getAllByText('使用画面へ').map((el) => el.closest('a')?.getAttribute('href'))
    expect(hrefs).toEqual(['/reminders/detail?id=re-1'])
  })
})

describe('テンプレート一覧の差し替え導線 (#891 N-135)', () => {
  /*
   * 一覧の行の操作は表側で見る。767px以下のカード（`MobileTableCards`）
   * にも同じ文・操作が出るので、画面全体では1件に定まらない。
   */
  const table = () => within(screen.getByRole('table'))
  async function openBlockedDelete() {
    stubTemplateGet(USED_BY)
    render(<TemplatesPage />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    await within(await screen.findByRole('table')).findByText('来店お礼')

    // U043: 副操作は行の「…」メニューへ。押してから項目を選ぶ。
    // メニューは最上層の器（MenuPortal）に出る。表とカードの両方の分が出るので
    // 先頭を選ぶ（どちらも同じ操作へつながる）。
    fireEvent.click(table().getByLabelText('テンプレート「来店お礼」の操作'))
    fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    await screen.findByText('「来店お礼」はまだ削除できません')
  }

  test('使用先の全行が個別のリンクで、1件目だけを開く導線はない', async () => {
    await openBlockedDelete()

    const dialog = screen.getByRole('dialog')
    const links = Array.from(dialog.querySelectorAll('a')).map((a) => a.getAttribute('href'))
    // 採用済みのV8の窓は2行と残り件数。全件は「すべて見る」から詳細へ渡す。
    expect(links).toEqual(['/auto-replies/edit?id=ar-1', '/scenarios/detail?id=sc-1'])
    expect(within(dialog).getByRole('button', { name: '使っている所をすべて見る' })).toBeTruthy()
    // 「Nか所の差し替え画面を開きます」と言いながら1件目しか開かなかった退行
    expect(dialog.textContent).not.toContain('か所の差し替え画面を開きます')
    fireEvent.click(within(dialog).getByRole('button', { name: '使っている所をすべて見る' }))
    cleanup()
    await renderDetailAndWait()
    expect(screen.getAllByText('使用画面へ').map((el) => el.closest('a')?.getAttribute('href'))).toEqual([
      '/auto-replies/edit?id=ar-1', '/scenarios/detail?id=sc-1', '/reminders/edit?id=re-1',
      '/rich-menus/edit?id=rg-1', '/inflow-links/detail?id=tl-1',
    ])
    expect(screen.getByText('予約後フォロー').closest('a')).toBeNull()
    expect(screen.getByText('予約後フォロー').closest('[title="旧形式・開ける画面がありません"]')?.getAttribute('title')).toContain('開ける画面がありません')
  })

  test('一覧ドロワーの使用先も個別の画面へ行く', async () => {
    stubTemplateGet(USED_BY)
    render(<TemplatesPage />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    await within(await screen.findByRole('table')).findByText('来店お礼')

    fireEvent.keyDown(table().getByText('来店お礼').closest('tr')!, { key: 'Enter' })
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    const panel = await screen.findByRole('dialog')
    await within(panel).findByText('予約')

    expect(within(panel).getByText('予約').closest('li')?.querySelector('a')?.getAttribute('href'))
      .toBe('/auto-replies/edit?id=ar-1')
    // 旧形式オートメーションはリンクにしない（別ID空間の画面へ飛ばさない）
    const automationText = within(panel).getByText('予約後フォロー（旧形式・画面からは開けません）')
    expect(automationText.closest('a')).toBeNull()
    expect(automationText.textContent).toContain('旧形式')
  })
})

describe('テンプレート編集の利用先表示 (IDEA-11)', () => {
  async function renderEditAndWait(usedBy = USED_BY, publishedVersion = 1) {
    stubTemplateGet(usedBy, null, publishedVersion)
    searchParams.value = new URLSearchParams('id=tpl-1')
    render(<TemplateEditPage />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    await screen.findByText('この変更が使われる場所（6か所）')
  }

  test('使用中のテンプレートは、保存の手前に利用先と予告が出る', async () => {
    await renderEditAndWait()

    /*
     * R237: 保存は下書きの保存で、利用先へは公開した内容だけが届く。
     * 「そのまま使われる」とは書かない。公開の場所も名指しする。
     */
    expect(screen.getByText(/下書きを保存しただけでは届きません/)).toBeTruthy()
    expect(screen.getByText(/「保存して公開」で使っている場所へ届きます/)).toBeTruthy()
    expect(screen.queryByText(/新しい内容がそのまま使われます/)).toBeNull()
    expect(screen.getByText(/シナリオ「来店後」2\s*通目/).closest('a')?.getAttribute('href'))
      .toBe('/scenarios/detail?id=sc-1')
    expect(screen.getByText('自動応答「予約」の返信').closest('a')?.getAttribute('href'))
      .toBe('/auto-replies/edit?id=ar-1')
    expect(screen.getByText('リマインダ「前日案内」').closest('a')?.getAttribute('href'))
      .toBe('/reminders/edit?id=re-1')
    expect(screen.getByText('リッチメニュー「基本」表').closest('a')?.getAttribute('href'))
      .toBe('/rich-menus/edit?id=rg-1')
    expect(screen.getByText('友だち追加URL「広告A」').closest('a')?.getAttribute('href'))
      .toBe('/inflow-links/detail?id=tl-1')
    // 旧形式オートメーションはリンクにしない
    const automation = screen.getByText(/オートメーション「予約後フォロー」/)
    expect(automation.closest('a')).toBeNull()
    expect(automation.textContent).toContain('旧形式')
  })

  test('R237: 未公開のテンプレートは、保存だけでは反映されないと分かる', async () => {
    await renderEditAndWait(USED_BY, 0)

    expect(screen.getByText(/まだ公開していません/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '下書きを保存' })).toBeTruthy()
    expect(screen.getByText(/「保存して公開」で使っている場所へ新しい内容が使われます/)).toBeTruthy()
    expect(screen.queryByText(/新しい内容がそのまま使われます/)).toBeNull()
  })

  test('使われていないテンプレートは「どこからも呼ばれていません」と出る', async () => {
    stubTemplateGet(EMPTY_USED_BY)
    searchParams.value = new URLSearchParams('id=tpl-1')
    render(<TemplateEditPage />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    const empty = await screen.findByTitle('この変更が使われる場所（0か所）。このテンプレートはまだどこからも呼ばれていません。')
    expect(empty.getAttribute('title')).toContain('0か所')
    expect(empty.getAttribute('title')).toContain('このテンプレートはまだどこからも呼ばれていません。')
  })
})

describe('質問テンプレートの使用数表示 (#891 N-142)', () => {
  test('全カテゴリの合計を「シナリオ N通」と誤表示しない', async () => {
    const question = { text: 'どれにしますか？', tapMode: 'single', choices: [{ label: 'A' }] }
    stubTemplateGet(USED_BY, question)
    searchParams.value = new URLSearchParams('id=tpl-1')
    render(<QuestionTemplatePage />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    await screen.findByText('この質問を使う場所')

    // USED_BY は6件（シナリオは1件だけ）。合計をシナリオ数とは言わない。
    expect(screen.getByText('使用先 6か所')).toBeTruthy()
    expect(screen.queryByText(/シナリオ \d+通/)).toBeNull()
  })
})
