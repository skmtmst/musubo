// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import {
  EFFECTIVE_LEGEND,
  LOAD_STATE_WORDS,
  MESSAGE_KIND_WORDS,
  NO_WRITE_PERMISSION,
  UNNAMED_ACCOUNT,
  actionWord,
  effectiveAccountWord,
  isCurrentAutoReplyLoad,
  matchTypeWord,
  messageKindWord,
  metricWord,
  responseTypeWord,
  templateWord,
  visibleAutoReplyLoadState,
} from '@/v8/auto-replies/auto-reply-words'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => '/auto-replies',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => ({ allowed: true, loading: false, reason: null }),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      autoReplies: {
        ...actual.api.autoReplies,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: [
            {
              id: 'rule-1', name: '営業時間案内', enabled: true, status: 'active', priority: 1,
              matchType: 'contains', keywords: ['営業時間'], responseType: 'template',
              templateId: 'tpl-1', templateName: '営業時間テンプレ', messageType: 'text',
              replyMessage: null, actions: [{ type: 'add_tag', tagName: '質問済み' }],
              lineAccountId: 'acc-1', folderId: null, updatedAt: '2026-12-01T00:00:00Z',
              runCount: 3, matchCount: 3, lastMatchedAt: '2026-12-01T00:00:00Z',
            },
            {
              id: 'rule-2', name: '無言ルール', enabled: true, status: 'active', priority: 2,
              matchType: 'exact', keywords: ['予約'], responseType: 'silent',
              templateId: null, templateName: null, messageType: 'text',
              replyMessage: null, actions: [], lineAccountId: 'acc-1', folderId: null,
              updatedAt: '2026-12-01T00:00:00Z', runCount: 0, matchCount: 0, lastMatchedAt: null,
            },
          ],
          pagination: { total: 2 },
        }),
        summary: vi.fn().mockResolvedValue({ success: true, data: { total: 2, active: 2, draft: 0, inactive: 0, matchedThisMonth: 3 } }),
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 2 }) },
      templates: { ...actual.api.templates, list: vi.fn().mockResolvedValue({ success: true, data: [{ id: 'tpl-1', name: '営業時間テンプレ' }] }) },
    },
  }
})

import AutoRepliesListV8 from '@/v8/auto-replies/list'

afterEach(cleanup)

/**
 * 画面に出してはいけない、作った側の言葉と保存してある値。
 *
 * `silent` `flex` `image` `text` `inline` は**返した文字の中に**混じって
 * いないかを見る。コード側の `r.responseType === 'silent'` のような比較は
 * 混じらないので、ここは**関数の返り値だけ**を相手にする。
 */
const INTERNAL_TOKENS = [
  'silent',
  'flex',
  'image',
  'inline',
  'automation',
  'match',
  'keyword',
  'template_id',
  'line_account_id',
  'not_applicable',
  'null',
  'undefined',
]

function expectNoInternalWord(text: string) {
  const lower = text.toLowerCase()
  for (const token of INTERNAL_TOKENS) {
    expect(lower, `「${text}」に内部語 ${token} が残っています`).not.toContain(token)
  }
  // 保存してある値がそのまま出ていないか。小文字が並ぶ形は保存値を疑う
  // （`LINE` のような商品名は大文字なので、これには当たらない）。
  expect(text, `「${text}」に英字の値が出ています`).not.toMatch(/[a-z]{4,}/)
}

describe('自動応答の一覧に出す言葉（内部語の置き換え表）', () => {
  it('返し方の内部コードを、運用者の言葉にする', () => {
    expect(responseTypeWord('silent').label).toBe('返信しない')
    expect(responseTypeWord('silent').note).toContain('後続処理')
    expect(responseTypeWord('silent').note).not.toContain('何もしません')
    expect(responseTypeWord('text').label).toBe('テキスト')
    expect(responseTypeWord('image').label).toBe('画像')
    expect(responseTypeWord('flex').label).toBe('カード')
  })

  it('知らない返し方でも、保存してある値をそのまま出さない', () => {
    for (const unknown of ['sticker', 'template_carousel', 'imagemap', 'ZZZ']) {
      const word = responseTypeWord(unknown)
      expect(word.label).toBe('未対応の返し方')
      expect(`${word.label}${word.note}`).not.toContain(unknown)
    }
  })

  it('返し方の言葉に、内部語が混じらない', () => {
    for (const code of ['silent', 'text', 'image', 'flex', 'なにか']) {
      const word = responseTypeWord(code)
      expectNoInternalWord(word.label)
      expectNoInternalWord(word.note)
    }
  })

  it('キーワードの見かたを、作った側の言い方で書かない', () => {
    expect(matchTypeWord('exact')).toBe('完全一致')
    expect(matchTypeWord('contains')).toBe('部分一致')
    expect(matchTypeWord('contains')).not.toBe('包含')
  })

  it('テンプレートを使わないルールに (inline) と出さない', () => {
    const word = templateWord(null, null)
    expect(word.label).toBe('この設定に直接入力')
    expect(word.linked).toBe(false)
    expectNoInternalWord(word.label)
    expectNoInternalWord(word.note)
  })

  it('テンプレートの名前が引けるときは、その名前とリンクを出す', () => {
    const word = templateWord('tpl_0001', '営業時間外のご案内')
    expect(word.label).toBe('営業時間外のご案内')
    expect(word.linked).toBe(true)
  })

  /** 断片でも運用の役に立たないうえ、画面写真に載って外へ出る。 */
  it('テンプレートの名前が引けなくても、IDの断片を出さない', () => {
    const id = 'a1b2c3d4-5e6f-4708-9a0b-1c2d3e4f5a6b'
    const word = templateWord(id, null)
    expect(word.linked).toBe(false)
    for (const part of [id, id.slice(0, 6), id.slice(0, 8), id.slice(0, 4)]) {
      expect(`${word.label}${word.note}`).not.toContain(part)
    }
    expect(word.label).toBe('テンプレートを表示できません')
  })

  it('テンプレート一覧の取得失敗を、削除や権限不足と決めつけない', () => {
    const word = templateWord('tpl_0001', null, false)
    expect(word.linked).toBe(false)
    expect(word.label).toBe('テンプレートを確認できません')
    expect(word.note).toContain('再読み込み')
    expect(word.note).not.toContain('削除する')
    expect(word.note).not.toContain('権限')
  })

  it('名前を引けないアカウントにも、IDの断片を出さない', () => {
    expect(UNNAMED_ACCOUNT.label).toBe('表示できないアカウント')
    expectNoInternalWord(UNNAMED_ACCOUNT.label)
    expectNoInternalWord(UNNAMED_ACCOUNT.note)
  })

  it('適用アカウントの3状態を、何が起きるかで書く', () => {
    expect(effectiveAccountWord('reply', 'inline').note).toContain('このアカウントで返信します')
    expect(effectiveAccountWord('reply', 'automation').note).toContain('つないである別の設定')
    expect(effectiveAccountWord('silent', null).note).toContain('後続処理')
    expect(effectiveAccountWord('silent', null).note).not.toContain('何もしません')
    expect(effectiveAccountWord('not_applicable', null).note).toContain('別のアカウント専用')
  })

  it('適用アカウントの言葉に、DBの列名や内部語が混じらない', () => {
    const cases = [
      effectiveAccountWord('reply', 'inline'),
      effectiveAccountWord('reply', 'automation'),
      effectiveAccountWord('silent', null),
      effectiveAccountWord('not_applicable', null),
    ]
    for (const word of cases) expectNoInternalWord(word.note)
  })

  it('凡例は札の3種類と1対1で並び、内部語を持たない', () => {
    expect(EFFECTIVE_LEGEND.map((row) => row.status)).toEqual([
      'reply',
      'silent',
      'not_applicable',
    ])
    for (const row of EFFECTIVE_LEGEND) expectNoInternalWord(row.text)
  })

  it('知らないアクションでも、保存してある値をそのまま出さない', () => {
    expect(actionWord('tag')).toBe('タグ操作')
    expect(actionWord('common_var')).toBe('共通情報操作')
    expect(actionWord('rich_menu_switch')).toBe('その他の処理')
    expectNoInternalWord(actionWord('rich_menu_switch'))
  })

  /**
   * R256: 送信・リマインダ・イベントの4種を「その他の処理」にまとめない。
   * 対応済み9種は編集画面（`ACTION_KINDS` の label）と同じ名称にする。
   * 変えたのは言い換えの表だけで、知らない値は出さない意図は変えない。
   */
  it('R256 対応済み9種は編集と同じ名称で判別できる', () => {
    expect(actionWord('tag')).toBe('タグ操作')
    expect(actionWord('friend_field')).toBe('友だち情報操作')
    expect(actionWord('support_mark')).toBe('対応マーク操作')
    expect(actionWord('scenario')).toBe('シナリオ操作')
    expect(actionWord('common_var')).toBe('共通情報操作')
    expect(actionWord('send_message')).toBe('テキスト送信')
    expect(actionWord('send_template')).toBe('テンプレート送信')
    expect(actionWord('reminder')).toBe('リマインダ操作')
    expect(actionWord('event_booking')).toBe('イベント予約操作')
    for (const type of [
      'tag', 'friend_field', 'support_mark', 'scenario', 'common_var',
      'send_message', 'send_template', 'reminder', 'event_booking',
    ]) {
      expectNoInternalWord(actionWord(type))
    }
  })

  it('メッセージ種別も日本語で出し、知らない値は値のまま出さない', () => {
    expect(messageKindWord('text')).toBe('テキスト')
    expect(messageKindWord('postback')).toBe('ボタンのタップ')
    expect(messageKindWord('imagemap')).toBe('その他のメッセージ')
    for (const kind of MESSAGE_KIND_WORDS) expectNoInternalWord(kind.label)
  })
})

describe('読み込みの状態を言い分ける', () => {
  it('読込中・取得失敗・権限不足の言い方を混ぜない', () => {
    expect(LOAD_STATE_WORDS.loading.label).toBe('読み込んでいます')
    expect(LOAD_STATE_WORDS.error.label).toBe('読み込めませんでした')
    expect(LOAD_STATE_WORDS.forbidden.label).toBe('見る権限がありません')
    expect(NO_WRITE_PERMISSION.label).toBe('操作する権限がありません')
    const all = Object.values(LOAD_STATE_WORDS).map((w) => w.label)
    expect(new Set(all).size).toBe(all.length)
  })

  it('数えられていないときに 0 と書かない', () => {
    expect(metricWord('ready', 0)).toBe('0')
    expect(metricWord('ready', 12)).toBe('12')
    expect(metricWord('loading', 0)).toBe('—')
    expect(metricWord('error', 12)).toBe('—')
    expect(metricWord('forbidden', 12)).toBe('—')
  })

  it('同じアカウントでも前世代、同じ世代でも別アカウントの返事を捨てる', () => {
    expect(isCurrentAutoReplyLoad('account-a', 'account-a', 2, 2)).toBe(true)
    expect(isCurrentAutoReplyLoad('account-a', 'account-a', 1, 2)).toBe(false)
    expect(isCurrentAutoReplyLoad('account-a', 'account-b', 2, 2)).toBe(false)
  })

  it('選択中と読み込み済みのアカウントが違う間は読込中として描く', () => {
    expect(visibleAutoReplyLoadState('ready', 'account-a', 'account-b')).toBe('loading')
    expect(visibleAutoReplyLoadState('error', 'account-a', 'account-b')).toBe('loading')
    expect(visibleAutoReplyLoadState('ready', 'account-b', 'account-b')).toBe('ready')
  })
})

describe('一覧の画面が置き換え表を通し内部語とテンプレート直リンクを出さない', () => {
  it('実描画した一覧に内部コード・内部ID断片・テンプレート画面リンクを出さない', async () => {
    verifiedStaffRole('owner')
    const { container } = render(createElement(AutoRepliesListV8))
    await screen.findByText('営業時間案内')
    expect(container.textContent).toContain('無言ルール')
    for (const banned of [
      '(inline)',
      '(未知 ',
      'line_account_id',
      'automation 経由',
      'automation rule',
      'silent rule',
      '適用外 (',
      '返信あり (',
      'match するが返信なし',
      '包含',
    ]) {
      expect(container.textContent, `画面に「${banned}」が出ています`).not.toContain(banned)
    }
    expect(container.querySelector('a[href="/templates"]')).toBeNull()
  })
})

/* 消せない状態・権限で断られた時・何が止まるかの文は list-behavior.test.tsx が削除の窓を開いて確かめる。 */
describe('削除確認 Gy9OK の絵と、押せる形', () => {

  it('確認の印を飾りとして出し、実行と取消を使える', () => {
    const confirm = vi.fn(), cancel = vi.fn()
    render(createElement(ConfirmDialog, {
      open: true, title: '削除しますか？', description: '内容を確かめてください。',
      titleIcon: createElement('svg', { 'data-testid': 'title-icon' }),
      confirmIcon: createElement('svg', { 'data-testid': 'confirm-icon' }),
      onConfirm: confirm, onCancel: cancel,
    }))
    expect(screen.getByRole('heading', { name: '削除しますか？' }).contains(screen.getByTestId('title-icon'))).toBe(true)
    expect(screen.getByTestId('title-icon').parentElement?.getAttribute('aria-hidden')).toBe('true')
    const action = screen.getByRole('button', { name: '実行する' })
    expect(action.contains(screen.getByTestId('confirm-icon'))).toBe(true)
    fireEvent.click(action)
    expect(confirm).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(cancel).toHaveBeenCalledOnce()
  })
})
