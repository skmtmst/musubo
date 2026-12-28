// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({
  path: '/getting-started',
  query: '',
  entryReady: true,
  accountId: 'account-1',
  staffId: 'staff-1',
  role: 'owner' as string | null,
  push: vi.fn((href: string) => {
    const [pathname = '/', search = ''] = href.split('#')[0].split('?')
    nav.path = pathname
    nav.query = search
  }),
  replace: vi.fn((href: string) => {
    const [pathname = '/', search = ''] = href.split('#')[0].split('?')
    nav.path = pathname
    nav.query = search
  }),
  resolveEntry: vi.fn(),
}))

const state = vi.hoisted(() => ({
  guide: {
    phase: 'done' as 'idle' | 'active' | 'paused' | 'done',
    stepKey: null as string | null,
    procedureIndex: 1,
    anchor: null,
    pausedAnchor: null,
    start: vi.fn(),
    startAt: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    reset: vi.fn(),
    complete: vi.fn(),
    advanceProcedure: vi.fn(),
  },
  arrived: false,
  summary: {
    steps: [
      { key: 'accounts', label: 'LINEアカウントをつなぐ', href: '/accounts', link: '開く →', done: true, state: 'done' as const },
      { key: 'precheck', label: '事前確認', href: '/?guide=precheck', link: '答える →', done: true, state: 'done' as const },
      { key: 'attributes', label: '卓と席を登録する', href: '/restaurant-test/tables', link: '開く →', done: true, state: 'done' as const },
      { key: 'hours', label: '営業時間を設定する', href: '/restaurant-test/google?tab=hours', link: '開く →', done: true, state: 'done' as const },
      { key: 'scenario', label: '予約枠と在庫を設定する', href: '/restaurant-test/inventory', link: '開く →', done: true, state: 'done' as const },
      { key: 'bookingSites', label: 'グルメサイトと連携する', href: '/restaurant-test/inventory?tab=channels', link: '開く →', done: true, state: 'done' as const },
      { key: 'richMenu', label: 'リッチメニューを選ぶ', href: '/?guide=richMenu', link: '開く →', done: true, state: 'done' as const },
      { key: 'firstMessage', label: '予約の流れを試す', href: '/?guide=firstMessage', link: '試す →', done: true, state: 'done' as const },
    ],
    done: 8,
    total: 8,
  },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/contexts/account-context', () => ({
  useOptionalAccount: () => ({ selectedAccountId: nav.accountId }),
}))
vi.mock('@/hooks/use-account-style', () => ({
  ACCOUNT_STYLE_UPDATED: 'musubo:account-style-updated',
  useAccountStyle: () => ({ status: 'ready', data: { style: 'restaurant', styleSelected: true, version: 1 } }),
}))
vi.mock('@/lib/staff-role', () => ({
  canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
  useStaffRole: () => nav.role,
}))
vi.mock('@/lib/staff-identity-state', () => ({
  readStaffIdentity: () => ({ id: nav.staffId, role: nav.role, readOnly: nav.role === 'viewer' }),
}))
vi.mock('@/lib/line-account-entry', () => ({
  isLineAccountEntryReady: () => nav.entryReady,
  subscribeLineAccountEntry: () => () => {},
  resolveLineAccountEntry: nav.resolveEntry,
}))
vi.mock('@/v8/dashboard/public/first-steps-model/index', () => ({
  useFirstSteps: () => ({
    status: 'ready',
    guide: state.guide,
    summary: state.summary,
    dismissed: false,
    arrived: state.arrived,
    dismissArrived: vi.fn(),
    refresh: vi.fn(),
    reload: vi.fn(),
    markStale: vi.fn(),
    invalidate: vi.fn(),
  }),
}))

import { guideEngineStorageKey, readGuideEngineState, writeGuideEngineState } from './guide-engine'
import { clearGuideReviewState, GuideHost } from './guide-host'
import { useSharedGuide } from './guide-shared'

function ProbeScreen() {
  const shared = useSharedGuide()
  return (
    <div>
      <span data-testid="path">{`${nav.path}${nav.query ? `?${nav.query}` : ''}`}</span>
      <span data-testid="done">{`${shared?.summary?.done ?? 0}/${shared?.summary?.total ?? 0}`}</span>
      <button type="button" onClick={() => shared?.guide.startReview?.()}>ガイドをもう一度見る</button>
      <span data-testid="can-review">{String(shared?.guide.canReview ?? false)}</span>
    </div>
  )
}

beforeEach(() => {
  localStorage.clear()
  nav.path = '/getting-started'
  nav.query = ''
  nav.entryReady = true
  nav.accountId = 'account-1'
  nav.staffId = 'staff-1'
  nav.role = 'owner'
  nav.push.mockClear()
  nav.replace.mockClear()
  nav.resolveEntry.mockReset().mockResolvedValue({ destination: 'dashboard' })
  state.arrived = false
  state.guide = {
    ...state.guide,
    phase: 'done',
    stepKey: null,
    procedureIndex: 1,
    start: vi.fn(),
    startAt: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    reset: vi.fn(),
    complete: vi.fn(),
    advanceProcedure: vi.fn(),
  }
  writeGuideEngineState(nav.accountId, { phase: 'done', stepKey: null, procedureIndex: 1 }, nav.staffId)
})

afterEach(() => {
  clearGuideReviewState()
  cleanup()
  localStorage.clear()
})

describe('完了後の「ガイドをもう一度見る」', () => {
  it('各手順の行き先へ順番に移り、戻る・次へ・終わるが働き、完了の窓を出さず保存状態や済みの印も変えない', () => {
    /* phase が done でない控え（arrived=true など）が残っていても、見直し中は完了の窓を出さない。 */
    state.guide = { ...state.guide, phase: 'idle' }
    state.arrived = true
    writeGuideEngineState(nav.accountId, { phase: 'done', stepKey: null, procedureIndex: 1 }, nav.staffId)
    const beforeStorage = localStorage.getItem(guideEngineStorageKey(nav.accountId, nav.staffId))

    const view = render(<GuideHost><ProbeScreen /></GuideHost>)
    fireEvent.click(screen.getByRole('button', { name: 'ガイドをもう一度見る' }))
    expect(nav.push).toHaveBeenLastCalledWith('/accounts')
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)

    /* 完了の窓を出さず、保存操作も一切呼ばず、済みの数も変わらない。 */
    expect(screen.queryByText(/設定が完了しました/)).toBeNull()
    expect(state.guide.start).not.toHaveBeenCalled()
    expect(state.guide.startAt).not.toHaveBeenCalled()
    expect(state.guide.complete).not.toHaveBeenCalled()
    expect(localStorage.getItem(guideEngineStorageKey(nav.accountId, nav.staffId))).toBe(beforeStorage)
    expect(readGuideEngineState(nav.accountId, nav.staffId).phase).toBe('done')
    expect(screen.getByTestId('done').textContent).toBe('8/8')

    let balloon = document.querySelector('[data-guide-balloon="review:1"]') as HTMLElement
    expect(balloon).not.toBeNull()
    expect(within(balloon).getByText('手順 1/8')).toBeTruthy()
    expect(within(balloon).getByText('LINEアカウントをつなぐ')).toBeTruthy()
    expect((within(balloon).getByRole('button', { name: '戻る' }) as HTMLButtonElement).disabled).toBe(true)

    /* 2段目（/?guide=precheck）は変更用の窓を開かず、機能設定（/settings）へ移る。 */
    fireEvent.click(within(balloon).getByRole('button', { name: '次へ' }))
    expect(nav.push).toHaveBeenLastCalledWith('/settings')
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    balloon = document.querySelector('[data-guide-balloon="review:2"]') as HTMLElement
    expect(within(balloon).getByText('手順 2/8')).toBeTruthy()
    expect(within(balloon).getByText('事前確認')).toBeTruthy()

    /* 「戻る」で1段目の画面へ戻れる。 */
    fireEvent.click(within(balloon).getByRole('button', { name: '戻る' }))
    expect(nav.push).toHaveBeenLastCalledWith('/accounts')
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    balloon = document.querySelector('[data-guide-balloon="review:1"]') as HTMLElement
    expect(within(balloon).getByText('手順 1/8')).toBeTruthy()

    /* 5段目（在庫）→ 6段目（予約経路タブ）→ 「戻る」で在庫タブへ戻る。 */
    for (const expected of ['/settings', '/restaurant-test/tables', '/restaurant-test/google?tab=hours', '/restaurant-test/inventory', '/restaurant-test/inventory?tab=channels']) {
      const current = document.querySelector('[data-guide-balloon]') as HTMLElement
      fireEvent.click(within(current).getByRole('button', { name: '次へ' }))
      expect(nav.push).toHaveBeenLastCalledWith(expected)
      view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    }
    balloon = document.querySelector('[data-guide-balloon="review:6"]') as HTMLElement
    expect(within(balloon).getByText('グルメサイトと連携する')).toBeTruthy()
    fireEvent.click(within(balloon).getByRole('button', { name: '戻る' }))
    expect(nav.push).toHaveBeenLastCalledWith('/restaurant-test/inventory')
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    balloon = document.querySelector('[data-guide-balloon="review:5"]') as HTMLElement
    expect(within(balloon).getByText('予約枠と在庫を設定する')).toBeTruthy()

    /* 7段目（/rich-menus）→ 8段目（/restaurant-test/reservations）まで進み、最終段で「終わる」。 */
    for (const expected of ['/restaurant-test/inventory?tab=channels', '/rich-menus', '/restaurant-test/reservations']) {
      const current = document.querySelector('[data-guide-balloon]') as HTMLElement
      fireEvent.click(within(current).getByRole('button', { name: '次へ' }))
      expect(nav.push).toHaveBeenLastCalledWith(expected)
      view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    }
    balloon = document.querySelector('[data-guide-balloon="review:8"]') as HTMLElement
    expect(within(balloon).getByText('手順 8/8')).toBeTruthy()
    expect((within(balloon).getByRole('button', { name: '次へ' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(balloon).getByRole('button', { name: '終わる' }))
    expect(document.querySelector('[data-guide-balloon]')).toBeNull()
    expect(localStorage.getItem(guideEngineStorageKey(nav.accountId, nav.staffId))).toBe(beforeStorage)
  })

  it('途中で別の画面へ移動してやめても変な状態を残さず、次に開いた時は手順1から始められる', () => {
    const view = render(<GuideHost><ProbeScreen /></GuideHost>)
    fireEvent.click(screen.getByRole('button', { name: 'ガイドをもう一度見る' }))
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    fireEvent.click(within(document.querySelector('[data-guide-balloon="review:1"]') as HTMLElement).getByRole('button', { name: '次へ' }))
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    expect(document.querySelector('[data-guide-balloon="review:2"]')).not.toBeNull()

    /* 利用者が左メニューなどで無関係な画面へ移ったら見直しはその場で終わる。 */
    nav.path = '/getting-started'
    nav.query = ''
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    expect(document.querySelector('[data-guide-balloon]')).toBeNull()

    /* もう一度押すと途中の2段目ではなく1段目から始まる。 */
    nav.push.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'ガイドをもう一度見る' }))
    expect(nav.push).toHaveBeenCalledWith('/accounts')
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    expect(document.querySelector('[data-guide-balloon="review:1"]')).not.toBeNull()
  })

  it('ページ遷移で GuideHost が張り直されても現在の手順を引き継ぎ、終わるで控えも消える', () => {
    const firstMount = render(<GuideHost><ProbeScreen /></GuideHost>)
    fireEvent.click(screen.getByRole('button', { name: 'ガイドをもう一度見る' }))
    firstMount.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    fireEvent.click(within(document.querySelector('[data-guide-balloon="review:1"]') as HTMLElement).getByRole('button', { name: '次へ' }))
    expect(nav.path).toBe('/settings')
    firstMount.unmount()

    const secondMount = render(<GuideHost><ProbeScreen /></GuideHost>)
    const balloon = document.querySelector('[data-guide-balloon="review:2"]') as HTMLElement
    expect(balloon).not.toBeNull()
    expect(within(balloon).getByText('事前確認')).toBeTruthy()
    fireEvent.click(within(balloon).getByRole('button', { name: '終わる' }))
    expect(document.querySelector('[data-guide-balloon]')).toBeNull()
    expect(window.sessionStorage.getItem('lh:v8:guide-review')).toBeNull()
    secondMount.unmount()
  })

  it('通常のガイドが途中の間は見直しを始められず、終わると始められる', () => {
    state.guide = { ...state.guide, phase: 'active', stepKey: 'accounts', procedureIndex: 1 }
    nav.path = '/accounts'
    const view = render(<GuideHost><ProbeScreen /></GuideHost>)
    expect(screen.getByTestId('can-review').textContent).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'ガイドをもう一度見る' }))
    expect(window.sessionStorage.getItem('lh:v8:guide-review')).toBeNull()
    expect(document.querySelector('[data-guide-balloon="review:1"]')).toBeNull()

    state.guide = { ...state.guide, phase: 'done', stepKey: null }
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    expect(screen.getByTestId('can-review').textContent).toBe('true')
  })

  it('見直しの途中で通常のガイドが始まったら、見直しを終える', () => {
    const view = render(<GuideHost><ProbeScreen /></GuideHost>)
    fireEvent.click(screen.getByRole('button', { name: 'ガイドをもう一度見る' }))
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    expect(document.querySelector('[data-guide-balloon="review:1"]')).not.toBeNull()

    state.guide = { ...state.guide, phase: 'active', stepKey: 'accounts', procedureIndex: 1 }
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    expect(document.querySelector('[data-guide-balloon="review:1"]')).toBeNull()
    expect(window.sessionStorage.getItem('lh:v8:guide-review')).toBeNull()
  })

  it('閲覧のみ・一般担当者は見直しを始められない', () => {
    nav.role = 'viewer'
    const view = render(<GuideHost><ProbeScreen /></GuideHost>)
    fireEvent.click(screen.getByRole('button', { name: 'ガイドをもう一度見る' }))
    expect(nav.push).not.toHaveBeenCalled()
    expect(document.querySelector('[data-guide-balloon]')).toBeNull()

    nav.role = 'staff'
    view.rerender(<GuideHost><ProbeScreen /></GuideHost>)
    fireEvent.click(screen.getByRole('button', { name: 'ガイドをもう一度見る' }))
    expect(nav.push).not.toHaveBeenCalled()
    expect(document.querySelector('[data-guide-balloon]')).toBeNull()
  })
})
