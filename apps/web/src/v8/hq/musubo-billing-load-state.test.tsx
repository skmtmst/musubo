// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'

const nav = vi.hoisted(() => {
  const push = vi.fn()
  const replace = vi.fn()
  return { query: '', push, replace, router: { push, replace } }
})
const mocks = vi.hoisted(() => ({
  lineAdditionGet: vi.fn(),
  lineAdditionAccept: vi.fn(),
  lineAdditionReconcile: vi.fn(),
  pricingGet: vi.fn(),
  pricingAccept: vi.fn(),
  finalLineEndGet: vi.fn(),
  finalLineEndChange: vi.fn(),
  resumptionGet: vi.fn(),
  resumptionAccept: vi.fn(),
  resumptionConnect: vi.fn(),
  resumptionComplete: vi.fn(),
  cardStatus: vi.fn(),
  cardSetup: vi.fn(),
  invoices: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn(), usePageCrumbs: vi.fn() }))
vi.mock('@/components/step-up-prompt', () => ({
  default: () => null,
  isStepUpRequired: () => false,
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: {
    musuboLineAddition: {
      get: mocks.lineAdditionGet,
      accept: mocks.lineAdditionAccept,
      reconcile: mocks.lineAdditionReconcile,
    },
    musuboOnboardingPricing: {
      get: mocks.pricingGet,
      accept: mocks.pricingAccept,
    },
    musuboFinalLineEnd: {
      get: mocks.finalLineEndGet,
      change: mocks.finalLineEndChange,
    },
    musuboLineResumption: {
      get: mocks.resumptionGet,
      accept: mocks.resumptionAccept,
      connect: mocks.resumptionConnect,
      complete: mocks.resumptionComplete,
    },
    hqBilling: {
      cardStatus: mocks.cardStatus,
      cardSetup: mocks.cardSetup,
      invoices: mocks.invoices,
    },
  },
}))

import MusuboLineAddition from './musubo-line-addition'
import MusuboFinalLineEndPage from './musubo-final-line-end-page'
import {
  MusuboLineResumptionCardPage,
  MusuboLineResumptionCompletePage,
  MusuboLineResumptionReviewPage,
} from './musubo-line-resumption-page'
import MusuboOnboardingPricingPage from '@/app/hq/onboarding/pricing/page'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  nav.query = ''
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function renderNode(node: React.ReactElement) {
  await act(async () => { root.render(node) })
}

function remount() {
  act(() => root.unmount())
  root = createRoot(host)
}

function findButton(label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent?.includes(label))
}

function findLink(label: string) {
  return [...host.querySelectorAll<HTMLAnchorElement>('a')]
    .find((anchor) => anchor.textContent?.includes(label))
}

function expectLockedAction(label: string, expectedReason: string) {
  const locked = findButton(label)
  expect(locked).toBeDefined()
  expect(locked!.getAttribute('aria-disabled')).toBe('true')
  expect(locked!.hasAttribute('data-permission-locked')).toBe(true)
  expect(locked!.disabled).toBe(false)
  const describedBy = locked!.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  expect(document.getElementById(describedBy!)?.textContent).toBe(expectedReason)
  act(() => { locked!.focus() })
  expect(document.body.textContent).toContain(expectedReason)
}

describe('統括の料金画面：状態ごとの読み込み表示', () => {
  describe('/hq/billing/line-addition（LINE追加の料金）', () => {
    it('401はログイン切れを案内し、ログイン画面へのリンクを出す', async () => {
      mocks.lineAdditionGet.mockRejectedValueOnce(new ApiError(401))
      await renderNode(<MusuboLineAddition />)
      expect(host.querySelector('[data-musubo-billing-load-state="unauthenticated"]')).not.toBeNull()
      expect(host.textContent).toContain('ログインが切れました')
      expect(host.textContent).toContain('もう一度ログインしてください')
      expect(findLink('ログインへ進む')?.getAttribute('href')).toBe('/login')
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('400などその他の4xxは通信確認を出さず表示できませんでしたと請求を見るを出す', async () => {
      mocks.lineAdditionGet.mockRejectedValueOnce(new ApiError(400))
      await renderNode(<MusuboLineAddition />)
      expect(host.querySelector('[data-musubo-billing-load-state="client-error"]')).not.toBeNull()
      expect(host.textContent).toContain('表示できませんでした')
      expect(host.textContent).not.toContain('通信の状態')
      expect(findLink('請求を見る')?.getAttribute('href')).toBe('/hq/billing')
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('403は権限案内を出し、主操作を隠さず灰色と理由で示す', async () => {
      mocks.lineAdditionGet.mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboLineAddition />)
      expect(host.querySelector('[data-musubo-billing-load-state="forbidden"]')).not.toBeNull()
      expect(host.textContent).toContain('LINEの追加料金は、オーナーか管理者だけが見られます')
      expectLockedAction('確認してLINE接続へ', PERMISSION_LOCK_REASON.manager)
      expect(findLink('請求を見る')?.getAttribute('href')).toBe('/hq/billing')
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('404は未登録の案内を出し、再読み込みボタンを出さない', async () => {
      mocks.lineAdditionGet.mockRejectedValueOnce(new ApiError(404))
      await renderNode(<MusuboLineAddition />)
      expect(host.querySelector('[data-musubo-billing-load-state="not-found"]')).not.toBeNull()
      expect(host.textContent).toContain('LINEの追加料金の条件がまだ登録されていません')
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('409の前提不足コードは契約・決済の前提不足を出し、再読み込みを出さない', async () => {
      mocks.lineAdditionGet.mockRejectedValueOnce(
        new ApiError(409, '追加料金を確認できませんでした', 'MUSUBO_ADDITION_PRECONDITION_UNMET'),
      )
      await renderNode(<MusuboLineAddition />)
      expect(host.querySelector('[data-musubo-billing-load-state="precondition"]')).not.toBeNull()
      expect(host.textContent).toContain('必要な契約や決済の情報がそろっていないため、LINEの追加料金を表示できません')
      expect(findLink('請求を見る')?.getAttribute('href')).toBe('/hq/billing')
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('409の一時失敗コードとcodeなし409は一時案内と再読み込みを出し、押し直すと再取得する', async () => {
      mocks.lineAdditionGet
        .mockRejectedValueOnce(new ApiError(409, '追加料金を確認できませんでした', 'MUSUBO_ADDITION_TEMPORARY_UNAVAILABLE'))
        .mockRejectedValueOnce(new ApiError(409, '追加料金を確認できませんでした'))
      await renderNode(<MusuboLineAddition />)
      expect(host.querySelector('[data-musubo-billing-load-state="temporary"]')).not.toBeNull()
      expect(host.textContent).toContain('今は確かめられませんでした')
      expect(host.textContent).toContain('少し時間をおいて、もう一度読み込んでください')
      const retry = findButton('もう一度読み込む')
      expect(retry).toBeDefined()
      await act(async () => { retry!.click() })
      expect(mocks.lineAdditionGet).toHaveBeenCalledTimes(2)
      expect(host.querySelector('[data-musubo-billing-load-state="temporary"]')).not.toBeNull()
      expect(findButton('もう一度読み込む')).toBeDefined()
    })

    it('5xxと通信失敗は読み込めませんでしたと再読み込みを出し、押し直すと再取得する', async () => {
      mocks.lineAdditionGet
        .mockRejectedValueOnce(new ApiError(503))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await renderNode(<MusuboLineAddition />)
      expect(host.querySelector('[data-musubo-billing-load-state="network"]')).not.toBeNull()
      expect(host.textContent).toContain('LINE追加料金を読み込めませんでした')
      expect(host.textContent).toContain('通信の状態を確認して、もう一度読み込んでください')
      const retry = findButton('もう一度読み込む')
      expect(retry).toBeDefined()
      await act(async () => { retry!.click() })
      expect(mocks.lineAdditionGet).toHaveBeenCalledTimes(2)
      expect(host.textContent).toContain('LINE追加料金を読み込めませんでした')
    })

    it('対象指定つきURLの404は従来の再開不可表示を保つ', async () => {
      nav.query = '?accountId=line-1'
      mocks.lineAdditionGet.mockRejectedValueOnce(new ApiError(404))
      await renderNode(<MusuboLineAddition />)
      expect(host.textContent).toContain('登録を再開できませんでした')
    })
  })

  describe('/hq/onboarding/pricing（使い始めの料金）', () => {
    it('401と400を通信失敗と分けて表示する', async () => {
      mocks.pricingGet.mockRejectedValueOnce(new ApiError(401))
      await renderNode(<MusuboOnboardingPricingPage />)
      expect(host.textContent).toContain('ログインが切れました')
      expect(findLink('ログインへ進む')?.getAttribute('href')).toBe('/login')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.pricingGet.mockRejectedValueOnce(new ApiError(400))
      await renderNode(<MusuboOnboardingPricingPage />)
      expect(host.textContent).toContain('表示できませんでした')
      expect(host.textContent).not.toContain('通信の状態')
      expect(findLink('請求を見る')?.getAttribute('href')).toBe('/hq/billing')
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('403は権限案内と灰色＋理由の主操作を出す', async () => {
      mocks.pricingGet.mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboOnboardingPricingPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="forbidden"]')).not.toBeNull()
      expect(host.textContent).toContain('使い始めの料金は、オーナーか管理者だけが見られます')
      expectLockedAction('同意してクレジットカード登録へ', PERMISSION_LOCK_REASON.manager)
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('404は利用条件の未登録を案内する', async () => {
      mocks.pricingGet.mockRejectedValueOnce(new ApiError(404, '利用条件が見つかりません'))
      await renderNode(<MusuboOnboardingPricingPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="not-found"]')).not.toBeNull()
      expect(host.textContent).toContain('使い始めの料金がまだ登録されていません')
      expect(findLink('請求を見る')?.getAttribute('href')).toBe('/hq/billing')
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('409の前提不足コードと一時409を分けて表示する', async () => {
      mocks.pricingGet.mockRejectedValueOnce(new ApiError(409, undefined, 'MUSUBO_PRICING_PRECONDITION_UNMET'))
      await renderNode(<MusuboOnboardingPricingPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="precondition"]')).not.toBeNull()
      expect(host.textContent).toContain('必要な契約や決済の情報がそろっていないため、料金を表示できません')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.pricingGet.mockRejectedValueOnce(new ApiError(409))
      await renderNode(<MusuboOnboardingPricingPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="temporary"]')).not.toBeNull()
      expect(host.textContent).toContain('今は確かめられませんでした')
      expect(findButton('もう一度読み込む')).toBeDefined()
    })

    it('通信失敗は読み込めませんでしたと再読み込みを出し、押し直すと再取得する', async () => {
      mocks.pricingGet
        .mockRejectedValueOnce(new ApiError(500))
        .mockRejectedValueOnce(new ApiError(404))
      await renderNode(<MusuboOnboardingPricingPage />)
      expect(host.textContent).toContain('使い始めの料金を読み込めませんでした')
      await act(async () => { findButton('もう一度読み込む')!.click() })
      expect(mocks.pricingGet).toHaveBeenCalledTimes(2)
      expect(host.textContent).toContain('使い始めの料金がまだ登録されていません')
    })
  })

  describe('/hq/billing/last-line-end（利用終了の状態）', () => {
    it('403はオーナー権限の案内と灰色＋理由の主操作を出す', async () => {
      mocks.finalLineEndGet.mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboFinalLineEndPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="forbidden"]')).not.toBeNull()
      expect(host.textContent).toContain('利用終了の状態は、オーナーだけが見られます')
      expectLockedAction('この内容で終了を予約する', PERMISSION_LOCK_REASON.owner)
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('404・前提不足409・一時409をそれぞれ区別して表示する', async () => {
      mocks.finalLineEndGet.mockRejectedValueOnce(new ApiError(404))
      await renderNode(<MusuboFinalLineEndPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="not-found"]')).not.toBeNull()
      expect(host.textContent).toContain('利用終了の対象がまだ登録されていません')

      remount()
      mocks.finalLineEndGet.mockRejectedValueOnce(new ApiError(409, undefined, 'MUSUBO_FINAL_LINE_END_PRECONDITION_UNMET'))
      await renderNode(<MusuboFinalLineEndPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="precondition"]')).not.toBeNull()
      expect(host.textContent).toContain('必要な契約や決済の情報がそろっていないため、利用終了の状態を表示できません')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.finalLineEndGet.mockRejectedValueOnce(new ApiError(409, undefined, 'MUSUBO_FINAL_LINE_END_TEMPORARY_UNAVAILABLE'))
      await renderNode(<MusuboFinalLineEndPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="temporary"]')).not.toBeNull()
      expect(host.textContent).toContain('今は確かめられませんでした')
      expect(findButton('もう一度読み込む')).toBeDefined()
    })

    it('5xxのときは読み込めませんでしたと再読み込みを出し、再取得できる', async () => {
      mocks.finalLineEndGet
        .mockRejectedValueOnce(new ApiError(502))
        .mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboFinalLineEndPage />)
      expect(host.textContent).toContain('利用終了の状態を読み込めませんでした')
      await act(async () => { findButton('もう一度読み込む')!.click() })
      expect(mocks.finalLineEndGet).toHaveBeenCalledTimes(2)
      expect(host.textContent).toContain('利用終了の状態は、オーナーだけが見られます')
    })
  })

  describe('/hq/billing/resume（利用再開の料金・カード・決済結果）', () => {
    it('再開料金の403はオーナー権限の案内と灰色＋理由の主操作を出す', async () => {
      mocks.resumptionGet.mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboLineResumptionReviewPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="forbidden"]')).not.toBeNull()
      expect(host.textContent).toContain('利用再開の料金は、オーナーだけが見られます')
      expectLockedAction('確認して次へ進む', PERMISSION_LOCK_REASON.owner)
      expect(findButton('もう一度読み込む')).toBeUndefined()
    })

    it('再開料金の409は接続回復コード・前提不足コード・一時409を分けて扱う', async () => {
      mocks.resumptionGet.mockRejectedValueOnce(
        new ApiError(409, undefined, 'MUSUBO_RESUMPTION_LINE_RECONNECT', { previousLineAccountId: 'line-prev' }),
      )
      await renderNode(<MusuboLineResumptionReviewPage />)
      expect(host.textContent).toContain('前回のLINE接続を確認できません')

      remount()
      mocks.resumptionGet.mockRejectedValueOnce(new ApiError(409, undefined, 'MUSUBO_RESUMPTION_PRECONDITION_UNMET'))
      await renderNode(<MusuboLineResumptionReviewPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="precondition"]')).not.toBeNull()
      expect(host.textContent).toContain('必要な契約や決済の情報がそろっていないため、再開時の料金を表示できません')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.resumptionGet.mockRejectedValueOnce(new ApiError(409, undefined, 'MUSUBO_RESUMPTION_TEMPORARY_UNAVAILABLE'))
      await renderNode(<MusuboLineResumptionReviewPage />)
      expect(host.querySelector('[data-musubo-billing-load-state="temporary"]')).not.toBeNull()
      expect(host.textContent).toContain('今は確かめられませんでした')
      expect(findButton('もう一度読み込む')).toBeDefined()
    })

    it('再開料金の通信失敗は読み込めませんでしたと再読み込みを出す', async () => {
      mocks.resumptionGet
        .mockRejectedValueOnce(new Error('通信できませんでした'))
        .mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboLineResumptionReviewPage />)
      expect(host.textContent).toContain('再開時の料金を読み込めませんでした')
      await act(async () => { findButton('もう一度読み込む')!.click() })
      expect(mocks.resumptionGet).toHaveBeenCalledTimes(2)
      expect(host.textContent).toContain('利用再開の料金は、オーナーだけが見られます')
    })

    it('再開カード画面の403・前提不足409・一時409・5xxを分けて表示する', async () => {
      mocks.resumptionGet.mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboLineResumptionCardPage />)
      expect(host.textContent).toContain('利用再開の手続きは、オーナーだけが見られます')
      expectLockedAction('前回のLINEを確認して再開', PERMISSION_LOCK_REASON.owner)

      remount()
      mocks.resumptionGet.mockRejectedValueOnce(new ApiError(409, undefined, 'MUSUBO_RESUMPTION_PRECONDITION_UNMET'))
      await renderNode(<MusuboLineResumptionCardPage />)
      expect(host.textContent).toContain('必要な契約や決済の情報がそろっていないため、再開の手続きを表示できません')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.resumptionGet.mockRejectedValueOnce(new ApiError(409))
      await renderNode(<MusuboLineResumptionCardPage />)
      expect(host.textContent).toContain('今は確かめられませんでした')
      expect(findButton('もう一度読み込む')).toBeDefined()

      remount()
      mocks.resumptionGet.mockRejectedValueOnce(new ApiError(500))
      await renderNode(<MusuboLineResumptionCardPage />)
      expect(host.textContent).toContain('再開の状態を読み込めませんでした')
      expect(findButton('もう一度読み込む')).toBeDefined()
    })

    it('決済結果画面の401・400・403・404・前提不足409・決済確認中409・5xxを分けて表示する', async () => {
      mocks.resumptionComplete.mockRejectedValueOnce(new ApiError(401))
      await renderNode(<MusuboLineResumptionCompletePage />)
      expect(host.textContent).toContain('ログインが切れました')
      expect(findLink('ログインへ進む')?.getAttribute('href')).toBe('/login')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.resumptionComplete.mockRejectedValueOnce(new ApiError(400))
      await renderNode(<MusuboLineResumptionCompletePage />)
      expect(host.textContent).toContain('表示できませんでした')
      expect(host.textContent).not.toContain('通信の状態')
      expect(findLink('請求を見る')?.getAttribute('href')).toBe('/hq/billing')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.resumptionComplete.mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboLineResumptionCompletePage />)
      expect(host.querySelector('[data-musubo-billing-load-state="forbidden"]')).not.toBeNull()
      expect(host.textContent).toContain('利用再開の決済結果は、オーナーだけが見られます')
      expect(findLink('請求を見る')?.getAttribute('href')).toBe('/hq/billing')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.resumptionComplete.mockRejectedValueOnce(new ApiError(404))
      await renderNode(<MusuboLineResumptionCompletePage />)
      expect(host.textContent).toContain('利用再開の決済結果が見つかりません')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.resumptionComplete.mockRejectedValueOnce(new ApiError(409, undefined, 'MUSUBO_RESUMPTION_PRECONDITION_UNMET'))
      await renderNode(<MusuboLineResumptionCompletePage />)
      expect(host.querySelector('[data-musubo-billing-load-state="precondition"]')).not.toBeNull()
      expect(host.textContent).toContain('必要な契約や決済の情報がそろっていないため、決済結果を表示できません')
      expect(findButton('もう一度読み込む')).toBeUndefined()

      remount()
      mocks.resumptionComplete.mockClear()
      mocks.resumptionComplete
        .mockRejectedValueOnce(new ApiError(409, undefined, 'MUSUBO_RESUMPTION_PAYMENT_PENDING'))
        .mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboLineResumptionCompletePage />)
      expect(host.querySelector('[data-musubo-billing-load-state="temporary"]')).not.toBeNull()
      expect(host.textContent).toContain('今は確かめられませんでした')
      expect(host.textContent).toContain('少し時間をおいて、もう一度読み込んでください')
      await act(async () => { findButton('もう一度読み込む')!.click() })
      expect(mocks.resumptionComplete).toHaveBeenCalledTimes(2)
      expect(host.textContent).toContain('利用再開の決済結果は、オーナーだけが見られます')

      remount()
      mocks.resumptionComplete.mockClear()
      mocks.resumptionComplete
        .mockRejectedValueOnce(new ApiError(503))
        .mockRejectedValueOnce(new ApiError(403))
      await renderNode(<MusuboLineResumptionCompletePage />)
      expect(host.textContent).toContain('利用再開の決済結果を読み込めませんでした')
      await act(async () => { findButton('もう一度読み込む')!.click() })
      expect(mocks.resumptionComplete).toHaveBeenCalledTimes(2)
      expect(host.textContent).toContain('利用再開の決済結果は、オーナーだけが見られます')
    })

    it('429は混み合いの待ち案内と再読み込みを出す', async () => {
      mocks.resumptionComplete.mockRejectedValueOnce(new ApiError(429, undefined, undefined, undefined, undefined, 15))
      await renderNode(<MusuboLineResumptionCompletePage />)
      expect(host.querySelector('[data-musubo-billing-load-state="rate-limited"]')).not.toBeNull()
      expect(host.textContent).toContain('混み合っています')
      expect(host.textContent).toContain('15秒ほど待ってから')
      expect(findButton('もう一度読み込む')).toBeDefined()
    })
  })
})
