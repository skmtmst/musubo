// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOOKING_MENUS_KEY, BOOKING_SETTINGS_KEY, type StaffMember } from '@line-crm/shared'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { buildStepsFromApi, type StyleSetupProgress } from '@/v8/settings/getting-started/steps'
import { FirstStepsCard, summarizeFirstSteps } from './first-steps'

function standardSteps(scenarioState: 'todo' | 'stalled' = 'todo') {
  return buildStepsFromApi([
    { key: 'accounts', state: 'todo', href: '/accounts', reason: null },
    { key: 'featureSet', state: 'done', href: '/settings?tab=features', reason: null },
    { key: 'attributes', state: 'done', href: '/tags?tab=tags', reason: null },
    { key: 'friendAdd', state: 'todo', href: '/friend-add-settings', reason: null },
    { key: 'scenario', state: scenarioState, href: '/scenarios', reason: null },
    { key: 'firstMessage', state: 'todo', href: '/', reason: null },
  ])
}

function setIdentity(overrides: Partial<StaffMember>) {
  rememberStaffIdentity({
    id: 'staff-1',
    name: '担当者',
    email: 'staff@example.invalid',
    role: 'staff',
    readOnly: false,
    accountScope: 'all',
    permissionKeys: [],
    permissionViewKeys: [],
    ...overrides,
  } as StaffMember)
}

function rowByLabel(label: string): HTMLElement {
  const item = screen.getAllByRole('listitem').find((el) => el.textContent?.includes(label))
  if (!item) throw new Error(`Row not found: ${label}`)
  return item
}

function expectLocked(row: HTMLElement, buttonName: string, expectedReason: string) {
  expect(within(row).queryByRole('link')).toBeNull()
  const button = within(row).getByRole('button', { name: buttonName })
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(button.hasAttribute('disabled')).toBe(false)
  expect(button.hasAttribute('href')).toBe(false)
  const reasonId = button.getAttribute('aria-describedby')
  expect(reasonId).toBeTruthy()
  expect(document.getElementById(reasonId!)?.textContent).toBe(expectedReason)
  return button
}

describe('はじめにやることカードの権限別導線', () => {
  beforeEach(() => {
    forgetStaffIdentity()
  })

  afterEach(() => {
    cleanup()
    forgetStaffIdentity()
  })

  it('担当者には管理者専用（レシピ・アカウント・友だち追加時）と権限不足の最初の1通を灰色＋理由で止め、必要権限が揃った段だけ開けて次候補にする', () => {
    const startAt = vi.fn()
    const summary = summarizeFirstSteps(standardSteps('todo'), 'standard', { style: 'standard', steps: { hours: { complete: true } } })
    expect(summary.total).toBe(5)
    const guide = { phase: 'idle' as const, stepKey: null, procedureIndex: 1, anchor: null, pausedAnchor: null, start: vi.fn(), pause: vi.fn(), resume: vi.fn(), reset: vi.fn(), advanceProcedure: vi.fn(), startAt }

    // '/chats' だけでは '/getting-started' が欠けているため、最初の1通も灰色で止まる
    setIdentity({ role: 'staff', permissionKeys: ['/tags', '/friend-add-settings', '/chats'] })
    const view = render(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="staff" guide={guide} />)

    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.queryByText(/営業時間/)).toBeNull()

    const recipeBtn = expectLocked(rowByLabel('シナリオを作る'), '開く', 'この操作はオーナーか管理者だけができます。')
    fireEvent.click(recipeBtn)
    expect(startAt).not.toHaveBeenCalled()

    const accountRow = rowByLabel('LINEアカウントをつなぐ')
    expectLocked(accountRow, '開く', 'この操作はオーナーか管理者だけができます。')
    expect(accountRow.hasAttribute('data-next')).toBe(false)

    expectLocked(rowByLabel('友だち追加時の配信を作る'), '開く', 'この操作はオーナーか管理者だけができます。')
    expectLocked(rowByLabel('最初の1通を受け取る'), '確かめる', 'この機能を変える権限がありません。オーナーか管理者に頼んでください。')
    expect(rowByLabel('最初の1通を受け取る').hasAttribute('data-next')).toBe(false)

    // 'message.test.send' だけ、'/getting-started' だけでも灰色で止まる
    for (const partialKeys of [['message.test.send'], ['/getting-started']]) {
      setIdentity({ role: 'staff', permissionKeys: partialKeys })
      view.rerender(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="staff" guide={guide} />)
      expectLocked(rowByLabel('最初の1通を受け取る'), '確かめる', 'この機能を変える権限がありません。オーナーか管理者に頼んでください。')
    }

    // '/getting-started' と '/chats'（または 'message.test.send'）が両方揃えば押せて次候補になる
    setIdentity({ role: 'staff', permissionKeys: ['/getting-started', '/chats'] })
    view.rerender(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="staff" guide={guide} />)

    const firstMessageRow = rowByLabel('最初の1通を受け取る')
    expect(firstMessageRow.hasAttribute('data-next')).toBe(true)
    const firstMessageLink = within(firstMessageRow).getByRole('link', { name: '最初の1通を受け取るを確かめる' })
    expect(firstMessageLink.getAttribute('href')).toBe('/getting-started#first-message')
    fireEvent.click(firstMessageLink)
    expect(startAt).toHaveBeenCalledWith('firstMessage')

    setIdentity({ role: 'staff', permissionKeys: ['/getting-started', 'message.test.send'] })
    view.rerender(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="staff" guide={guide} />)
    expect(within(rowByLabel('最初の1通を受け取る')).getByRole('link', { name: '最初の1通を受け取るを確かめる' }).getAttribute('href')).toBe('/getting-started#first-message')
  })

  it('サロン・相談の予約設定は /booking/menus だけでは担当者・受付枠を灰色で止め、booking.settings と /booking/bookings が揃えば開ける', () => {
    const salonProgress: StyleSetupProgress = {
      style: 'salon',
      steps: {
        attributes: { complete: false },
        hours: { complete: false },
        friendAdd: { complete: false },
        scenario: { complete: false },
      },
    }
    const summary = summarizeFirstSteps(standardSteps('stalled'), 'salon', salonProgress)

    // メニュー編集鍵 '/booking/menus' だけでは、担当者（?tab=staff）と受付枠（?tab=hours）は灰色
    setIdentity({ role: 'staff', permissionKeys: [BOOKING_MENUS_KEY] })
    const view = render(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="staff" />)
    expect(within(rowByLabel('メニューを登録する')).getByRole('link').getAttribute('href')).toBe('/booking/menus')
    expectLocked(rowByLabel('担当者を登録する'), '開く', 'この機能を変える権限がありません。オーナーか管理者に頼んでください。')
    expectLocked(rowByLabel('予約の受付を確認する'), '開く', 'この機能を変える権限がありません。オーナーか管理者に頼んでください。')

    // booking.settings と /booking/bookings が揃えば担当者・受付枠も開ける。営業時間は引き続き管理者専用
    setIdentity({
      role: 'staff',
      permissionKeys: [BOOKING_MENUS_KEY, '/booking/bookings', BOOKING_SETTINGS_KEY],
    })
    view.rerender(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="staff" />)
    expect(within(rowByLabel('担当者を登録する')).getByRole('link').getAttribute('href')).toBe('/booking/menus?tab=staff')
    expect(within(rowByLabel('予約の受付を確認する')).getByRole('link').getAttribute('href')).toBe('/booking/menus?tab=hours')
    expectLocked(rowByLabel('営業時間を決める'), '開く', 'この操作はオーナーか管理者だけができます。')

    // 営業時間が完了済みでも、担当者には管理者専用として開くボタンを止めたままにする
    const completedHoursSummary = summarizeFirstSteps(standardSteps('stalled'), 'salon', {
      ...salonProgress,
      steps: { ...salonProgress.steps, hours: { complete: true } },
    })
    view.rerender(<FirstStepsCard summary={completedHoursSummary} folded={false} onToggle={() => {}} role="staff" />)
    expectLocked(rowByLabel('営業時間を決める'), '開く', 'この操作はオーナーか管理者だけができます。')
  })

  it('全社管理者にはレシピとアカウントの導線をリンクで出し、店舗限定の管理者にはアカウントだけ統括管理者理由で止める', () => {
    const summary = summarizeFirstSteps(standardSteps('todo'), 'standard')
    setIdentity({ role: 'admin', accountScope: 'all' })
    const view = render(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="admin" />)
    expect(within(rowByLabel('シナリオを作る')).getByRole('link').getAttribute('href')).toBe('/recipes')
    expect(within(rowByLabel('LINEアカウントをつなぐ')).getByRole('link').getAttribute('href')).toBe('/accounts')

    setIdentity({ role: 'admin', accountScope: 'accounts' })
    view.rerender(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="admin" />)
    expectLocked(rowByLabel('LINEアカウントをつなぐ'), '開く', 'この操作は統括の管理者だけができます。')
    expect(within(rowByLabel('シナリオを作る')).getByRole('link').getAttribute('href')).toBe('/recipes')
  })

  it('飲食スタイルの店舗設定は通常 staff を管理者理由で止め、統括担当者（hqRole=operator）には開く', () => {
    const progress: StyleSetupProgress = {
      style: 'restaurant',
      steps: {
        richMenu: { complete: false },
        attributes: { complete: false },
        hours: { complete: false },
        friendAdd: { complete: false },
        scenario: { complete: false },
        followup: { complete: false },
      },
    }
    const summary = summarizeFirstSteps(standardSteps('todo'), 'restaurant', progress)
    setIdentity({ role: 'staff', permissionKeys: ['/tags', '/restaurant-test/tables', '/restaurant-test/menu'] })
    const view = render(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="staff" />)

    // A02：リッチメニューの行の操作名は「選ぶ」。権限の止め方はほかの行と同じ。
    expectLocked(rowByLabel('リッチメニューを選ぶ'), '選ぶ', 'この操作はオーナーか管理者だけができます。')
    for (const label of [
      '卓と席を登録する',
      '営業時間を設定する',
      'コースとメニューを登録する',
      '予約枠と在庫を設定する',
      'LINE来店フォローを確認する',
    ]) {
      expectLocked(rowByLabel(label), '開く', 'この操作はオーナーか管理者だけができます。')
    }

    setIdentity({ role: 'staff', hqRole: 'operator', accountScope: 'all' })
    view.rerender(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="staff" />)
    expect(within(rowByLabel('卓と席を登録する')).getByRole('link').getAttribute('href')).toBe('/restaurant-test/tables')
    expect(within(rowByLabel('リッチメニューを選ぶ')).getByRole('link').getAttribute('href')).toBe('/?guide=richMenu')
  })

  it('閲覧のみでは全段を閲覧のみの理由で止める', () => {
    setIdentity({ role: 'viewer', readOnly: true })
    const summary = summarizeFirstSteps(standardSteps('todo'), 'standard')
    render(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} readOnly role="viewer" />)
    expectLocked(rowByLabel('シナリオを作る'), '開く', '閲覧のみのため変更できません。オーナーか管理者に頼んでください。')
    expectLocked(rowByLabel('LINEアカウントをつなぐ'), '開く', '閲覧のみのため変更できません。オーナーか管理者に頼んでください。')
  })
})
