// @vitest-environment happy-dom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IdentityCandidateDetail } from '@line-crm/shared'
import type { IdentityCandidateWithProfiles } from '@/lib/api'
import IdentityDecisionDialog from './identity-decision-dialog'
import {
  IdentityAssurance,
  IdentityEvidenceList,
  IdentityHistoryList,
  IdentityImpactList,
  IdentitySubjectCard,
} from './identity-parts'
import { IdentityStateBlock } from './identity-state'

const reviewMocks = vi.hoisted(() => ({
  review: vi.fn(),
  ecOps: vi.fn(),
}))
const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/ec-commerce/identity-candidates',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/components/identity/identity-review', async (orig: () => Promise<typeof import('@/components/identity/identity-review')>) => ({
  ...(await orig()),
  useIdentityReview: (...args: unknown[]) => reviewMocks.review(...args),
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      ecCommerce: {
        ...actual.api.ecCommerce,
        operationIdentityCandidates: reviewMocks.ecOps,
      },
    },
  }
})

import FriendIdentityCandidatesPage from '@/app/friends/identity-candidates/page'
import EcIdentityCandidatesPage from '@/app/ec-commerce/identity-candidates/page'
import { ApiError } from '@/lib/api'

/**
 * 画面確認（`scripts/visual-qa/fixtures.mjs`）が返すのと同じ形。
 *
 * 別の形で書くと、試験は通るのに画面は落ちる。型を通して固定する。
 */
const CANDIDATE: IdentityCandidateDetail = {
  id: 'identity-friend-1',
  kind: 'friend_duplicate',
  status: 'pending',
  version: 1,
  confidence: { score: 92, label: 'very_high' },
  left: {
    kind: 'friend', id: 'friend-identity-left', label: '見本 161', detail: '支店',
    lineAccountId: 'visual-qa-account', lineAccountName: '画面確認アカウント', shopKey: null,
    attributes: [
      { label: 'メールアドレス', valuePreview: 'ta***@example.com', verified: true },
      { label: '電話番号', valuePreview: null, verified: false },
    ],
  },
  right: {
    kind: 'friend', id: 'friend-identity-right', label: '見本 171', detail: '本店',
    lineAccountId: 'visual-qa-account', lineAccountName: '画面確認アカウント', shopKey: null,
    attributes: [{ label: 'メールアドレス', valuePreview: 'ta***@example.com', verified: true }],
  },
  evidence: [
    { key: 'verified_email', label: '確認済みのメールアドレスが同じ', strength: 'strong', verified: true, valuePreview: 'ta***@example.com' },
    { key: 'similar_name', label: '表示名が似ている', strength: 'weak', verified: false, valuePreview: null },
  ],
  impact: [
    { key: 'duplicate_deliveries', label: '重複配信', value: 3, unit: '通', note: null },
    { key: 'past_messages', label: '過去のLINE送信', value: 0, unit: '通', note: '再送しません' },
    { key: 'orders', label: '注文', value: null, unit: '件', note: '取得元を接続後に表示' },
  ],
  history: [],
  detectedAt: '2026-08-30T10:00:00.000Z',
  reviewedAt: null,
  canDecide: true,
  canUndo: false,
  undoNote: '判定を取り消すと、根拠を確認する候補へ戻ります。',
}

const CANDIDATE_WITH_PROFILES: IdentityCandidateWithProfiles = {
  ...CANDIDATE,
  profileCandidates: [{
    fieldKey: 'display_name',
    fieldLabel: 'LINE表示名',
    options: [
      { sourceFriendId: CANDIDATE.left.id, sourceLabel: '候補A', valuePreview: '見本 161', verified: false },
      { sourceFriendId: CANDIDATE.right.id, sourceLabel: '候補B', valuePreview: '見本 171', verified: false },
    ],
  }],
  tagCandidates: [{ id: 'tag-vip', name: 'VIP', color: null, sourceFriendIds: [CANDIDATE.left.id] }],
}

describe('本人照合の候補部品', () => {
  it('未取得と実値0を別々に出す', () => {
    const html = renderToStaticMarkup(<IdentityImpactList impact={CANDIDATE.impact} />)
    expect(html).toContain('3通')
    expect(html).toContain('0通')
    expect(html).toContain('—（未取得）')
    // 「0通」と「—（未取得）」が同じ扱いになっていないこと。
    expect(html).toMatch(/data-identity-impact="past_messages"[^>]*>0通</)
    expect(html).toMatch(/data-identity-impact="orders"[^>]*>—（未取得）</)
  })

  it('根拠の強さと確認済みかどうかを出す', () => {
    const html = renderToStaticMarkup(
      <IdentityEvidenceList evidence={CANDIDATE.evidence} confidence={CANDIDATE.confidence} />,
    )
    expect(html).toContain('確からしさ とても高い')
    expect(html).toContain('決め手になる')
    expect(html).toContain('参考')
    expect(html).toContain('確認済み')
    expect(html).toContain('未確認')
  })

  it('候補の値はマスク済みのまま出し、無い項目は「—（未取得）」にする', () => {
    const html = renderToStaticMarkup(<IdentitySubjectCard side="候補A" subject={CANDIDATE.left} />)
    expect(html).toContain('ta***@example.com')
    expect(html).toContain('—（未取得）')
    // 内部IDは操作に使うだけで、本文には出さない。
    expect(html).not.toContain('friend-identity-left')
    expect(html).not.toContain('visual-qa-account')
  })

  it('元の記録を消さないことと、取り消しても履歴が残ることを言う', () => {
    const html = renderToStaticMarkup(<IdentityAssurance>結び付けます。</IdentityAssurance>)
    expect(html).toContain('元の友だち・注文・LINEアカウントは消えません')
    expect(html).toContain('判定を取り消しても、元の友だち・注文と判断の履歴は残ります。')
  })

  it('まだ判断していない候補で、履歴を空欄にしない', () => {
    const html = renderToStaticMarkup(<IdentityHistoryList history={[]} />)
    expect(html).toContain('判断の履歴')
    expect(html).toContain('まだ判断していません。')
  })
})

describe('本人照合の状態部品', () => {
  it('読込・空・失敗・権限不足を言い分ける', () => {
    const empty = renderToStaticMarkup(
      <IdentityStateBlock state="empty" failure={null} emptyTitle="候補はありません" emptyDescription="見つかると並びます。" />,
    )
    expect(empty).toContain('候補はありません')

    const loading = renderToStaticMarkup(
      <IdentityStateBlock state="loading" failure={null} emptyTitle="x" emptyDescription="y" />,
    )
    expect(loading).toContain('読み込んでいます')
    expect(loading).not.toContain('候補はありません')

    const forbidden = renderToStaticMarkup(
      <IdentityStateBlock
        state="forbidden"
        failure={{ kind: 'forbidden', title: 'この候補を見る権限がありません', description: '追加を依頼してください。' }}
        emptyTitle="x"
        emptyDescription="y"
      />,
    )
    expect(forbidden).toContain('data-list-state="forbidden"')
    expect(forbidden).toContain('この候補を見る権限がありません')

    const error = renderToStaticMarkup(
      <IdentityStateBlock
        state="error"
        failure={{ kind: 'error', title: '本人照合の候補を表示できませんでした', description: '時間をおいて読み直してください。' }}
        emptyTitle="x"
        emptyDescription="y"
      />,
    )
    expect(error).toContain('data-list-state="error"')
  })

  it('通常のときは状態の1枚を描かない', () => {
    const html = renderToStaticMarkup(
      <IdentityStateBlock state="ready" failure={null} emptyTitle="x" emptyDescription="y" />,
    )
    expect(html).toBe('')
  })
})

describe('判定窓', () => {
  it('採用値と利用目的の3確認を判定前に出す', () => {
    const html = renderToStaticMarkup(
      <IdentityDecisionDialog open candidate={CANDIDATE_WITH_PROFILES} busy={false} onCancel={() => {}} onSubmit={() => {}} />,
    )
    expect(html).toContain('統合プロフィールに採用する値')
    expect(html).toContain('画面確認アカウント・見本 161：見本 161')
    expect(html).toContain('利用目的と同意・規約の確認')
    expect(html.match(/type="checkbox"/g)).toHaveLength(3)
  })
  it('3つの判定と理由入力を出し、理由が空なら送れない', () => {
    const html = renderToStaticMarkup(
      <IdentityDecisionDialog
        open
        candidate={CANDIDATE}
        busy={false}
        onCancel={() => {}}
        onSubmit={() => {}}
      />,
    )
    expect(html).toContain('同じ人として結び付ける')
    expect(html).toContain('別人として記録する')
    expect(html).toContain('保留にする')
    // #976 U086: 「（必須）」の文字列ではなく共通の必須札を出す
    expect(html).toMatch(/判定の理由<span[^>]*>必須<\/span>/)
    expect(html).toContain('別人として記録し、根拠が変わるまで候補へ戻しません。')
    expect(html).toContain('理由を書くと判定できます。')
    // 理由が空のうちは押せない。
    expect(html).toMatch(/<button[^>]*disabled[^>]*>同じ人として結び付ける</)
  })

  it('友だち同士の判定では再処理の範囲を出さない', () => {
    // Worker は友だち同士に `reprocess` を送ると 422 を返す。
    const html = renderToStaticMarkup(
      <IdentityDecisionDialog open candidate={CANDIDATE} busy={false} onCancel={() => {}} onSubmit={() => {}} />,
    )
    expect(html).not.toContain('過去の扱い')
  })

  it('ECの照合では、既定が「今後だけ」であることを出す', () => {
    const html = renderToStaticMarkup(
      <IdentityDecisionDialog
        open
        candidate={{ ...CANDIDATE, kind: 'ec_member' }}
        busy={false}
        onCancel={() => {}}
        onSubmit={() => {}}
      />,
    )
    expect(html).toContain('過去の扱い')
    expect(html).toContain('今後の注文だけ結び付ける（過去のLINE送信は再送しません）')
  })
})

describe('友だち照合・EC会員照合の実描画と状態分岐', () => {
  const makeReview = (overrides?: Record<string, unknown>) => ({
    state: 'ready' as const,
    failure: null,
    items: [{ ...CANDIDATE, leftLabel: '田中 はなこ', rightLabel: '田中 花子', evidenceSummary: ['メールアドレスが一致'], impactSummary: [] }],
    selected: CANDIDATE,
    selectedId: CANDIDATE.id,
    select: vi.fn(),
    reload: vi.fn(),
    statusFilter: 'pending',
    setStatusFilter: vi.fn(),
    counts: { pending: 1, merged: 0, dismissed: 0, deferred: 0 },
    decide: vi.fn(),
    undo: vi.fn(),
    busy: false,
    actionError: '',
    ...overrides,
  })

  beforeEach(() => {
    reviewMocks.review.mockReturnValue(makeReview())
    reviewMocks.ecOps.mockResolvedValue({
      success: true,
      data: {
        summary: { autoLinked: 5, candidates: 1, unlinked: 2, unlinkedRevenue: 12000 },
        items: [],
      },
    })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('友だち照合画面はfriend_duplicateを読み、失敗時は候補を描かず状態部品を出す', () => {
    reviewMocks.review.mockReturnValue(makeReview({
      state: 'error',
      failure: { kind: 'error', title: '本人照合の候補を表示できませんでした', description: '読み直してください。' },
    }))
    const { container } = render(<FriendIdentityCandidatesPage />)
    expect(reviewMocks.review).toHaveBeenCalledWith('friend_duplicate')
    expect(container.querySelector('[data-list-state="error"]')).not.toBeNull()
    expect(container.textContent).not.toContain('ta***@example.jp')
  })

  it('EC会員照合画面はec_memberと選択アカウントを読み、運用集計の失敗・403でも候補を残す', async () => {
    reviewMocks.ecOps.mockRejectedValue(new ApiError(500, 'unavailable'))
    render(<EcIdentityCandidatesPage />)
    expect(reviewMocks.review).toHaveBeenCalledWith('ec_member', { lineAccountId: 'acc-1' })
    await waitFor(() => expect(document.body.textContent).toContain('読み込めませんでした'))
    expect(document.body.textContent).toContain('メールアドレスが一致')
    expect(document.body.textContent).toContain('結びついていない —')
    cleanup()

    reviewMocks.ecOps.mockRejectedValue(new ApiError(403, 'forbidden'))
    render(<EcIdentityCandidatesPage />)
    await waitFor(() => expect(document.body.textContent).toContain('表示する権限がありません'))
    expect(document.body.textContent).toContain('メールアドレスが一致')
  })
})
