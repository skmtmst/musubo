// @vitest-environment happy-dom
/*
 * 監査 W156：たまる決めごとの編集で、前のルールの遅い応答が今のルールの欄に入らない。
 */
import React from 'react'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { rememberSessionSnapshot, forgetSessionSnapshot } from '@/lib/session-snapshot'
import type { OpsImpersonation } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { rememberStaffIdentity, readStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, settle, stubFetchNotFound, type Mounted } from '@/test-utils/race'

const fixture = vi.hoisted(() => ({
  id: 'rule-a',
  accountId: 'account-1' as string | null,
  accountLoading: false,
  pending: [] as Array<{ resolve: (v: unknown) => void }>,
}))

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(`id=${fixture.id}`),
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/mileage/earning-rules/edit',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fixture.accountId,
    selectedAccount: fixture.accountId ? { id: fixture.accountId, name: '見本のお店' } : null,
    loading: fixture.accountLoading,
  }),
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      mileage: {
        ...actual.api.mileage,
        earningRulesV6: () => new Promise((resolve) => { fixture.pending.push({ resolve }) }),
      },
    },
  }
})

const { default: V8EarningRuleEdit } = await import('./v8-earning-rule-edit')

function rule(id: string, name: string) {
  return {
    id,
    draftVersion: 1,
    draft: {
      name, eventType: 'manual', source: null, amount: 10, initialStatus: 'available',
      validFrom: null, validUntil: null, expiresAfterDays: null, cancellationEventTypes: [],
      targetConditions: null, sortOrder: 0, notification: { enabled: true, messageTemplate: '' },
    },
  }
}
const listOf = (...items: unknown[]) => ({ success: true, data: { items, pagination: { total: items.length } } })

let view: Mounted
beforeEach(() => {
  forgetSessionSnapshot()
  verifiedStaffRole('owner')
  fixture.id = 'rule-a'
  fixture.accountId = 'account-1'
  fixture.accountLoading = false
  fixture.pending = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  stubFetchNotFound()
  view = mount()
})
afterEach(async () => {
  await view.unmount()
  forgetStaffIdentity()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('たまる決めごとの編集（W156）', () => {
  it('A の読み込み中に B へ移り、B の後に A が届いても欄は B のまま', async () => {
    await view.render(<V8EarningRuleEdit />)
    await settle()
    const first = fixture.pending[0]
    fixture.id = 'rule-b'
    await view.render(<V8EarningRuleEdit />)
    await settle()
    const second = fixture.pending[fixture.pending.length - 1]
    expect(second).not.toBe(first)
    second.resolve(listOf(rule('rule-a', 'Aのルール'), rule('rule-b', 'Bのルール')))
    await settle()
    first.resolve(listOf(rule('rule-a', 'Aのルール'), rule('rule-b', 'Bのルール')))
    await settle()
    const input = view.host.querySelector<HTMLInputElement>('input[aria-label="ルール名"]')
    expect(input?.value).toBe('Bのルール')
  })
})

describe('欄で知らせて移る', () => {
  it('ルール名を消し、付与マイルを0にして保存すると、口を呼ばず2つの欄が赤くなり、ルール名の欄へ移る', async () => {
    const { api } = await import('@/lib/api')
    const saveDraft = vi.spyOn(api.mileage, 'saveEarningRuleDraft')
    await view.render(<V8EarningRuleEdit />)
    await settle()
    fixture.pending[fixture.pending.length - 1].resolve(listOf(rule('rule-a', 'Aのルール')))
    await settle()
    const { fireEvent } = await import('@testing-library/react')
    const name = view.host.querySelector<HTMLInputElement>('input[aria-label="ルール名"]')!
    const amount = view.host.querySelector<HTMLInputElement>('input[aria-label="付与マイル"]')!
    fireEvent.change(name, { target: { value: '' } })
    fireEvent.change(amount, { target: { value: '0' } })
    await settle()
    const save = Array.from(view.host.querySelectorAll('button')).find((b) => b.textContent?.includes('下書きを保存'))!
    fireEvent.click(save)
    await settle()
    await new Promise((r) => requestAnimationFrame(r))
    expect(saveDraft).not.toHaveBeenCalled()
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(view.host.querySelector('#er-name-error')?.textContent).toBe('ルール名を入力してください')
    expect(view.host.querySelector('#er-amount-error')?.textContent).toBe('付与マイルは1以上の整数で入力してください')
    expect(document.activeElement).toBe(name)
  })
})

it('マイル365日とルール終了日なしを読み込み、保存する', async () => {
  const { api } = await import('@/lib/api')
  const saveDraft = vi.spyOn(api.mileage, 'saveEarningRuleDraft').mockRejectedValueOnce(new Error('offline'))
  const base = rule('rule-a', '架空のルール')
  const data = { ...base, draft: { ...base.draft, expiresAfterDays: 365 } }
  await view.render(<V8EarningRuleEdit />)
  await settle()
  fixture.pending[fixture.pending.length - 1].resolve(listOf(data))
  await settle()
  expect(view.host.querySelector<HTMLInputElement>('input[aria-label="有効期限の日数"]')?.value).toBe('365')
  const { fireEvent } = await import('@testing-library/react')
  fireEvent.change(view.host.querySelector<HTMLInputElement>('input[aria-label="付与マイル"]')!, { target: { value: '11' } })
  await settle()
  fireEvent.click(Array.from(view.host.querySelectorAll('button')).find((button) => button.textContent?.includes('下書きを保存'))!)
  await settle()
  expect(saveDraft).toHaveBeenCalledWith('rule-a', expect.objectContaining({ draft: expect.objectContaining({ expiresAfterDays: 365, validUntil: null }) }))
  saveDraft.mockRestore()
})


it('付与対象の補足は？で開き、通知は差し込み済みの吹き出しで見せ、保存する文は変えない', async () => {
  const { api } = await import('@/lib/api')
  const saveDraft = vi.spyOn(api.mileage, 'saveEarningRuleDraft').mockRejectedValueOnce(new Error('offline'))
  const template = 'ありがとうございます。{awardedMiles} マイルが付きました。現在の残高は {balance} マイルです。'
  const base = rule('rule-a', '架空のルール')
  await view.render(<V8EarningRuleEdit />)
  await settle()
  fixture.pending[fixture.pending.length - 1].resolve(listOf({ ...base, draft: { ...base.draft, notification: { enabled: true, messageTemplate: template } } }))
  await settle()
  const target = view.host.querySelector('section[aria-label="だれに付けるか"]')!
  const help = target.querySelector<HTMLButtonElement>('h2 button')!
  expect(help.getAttribute('aria-expanded')).toBe('false')
  expect(target.textContent).not.toContain('回数制限')
  expect(target.textContent).not.toContain('1日の回数')
  expect(target.textContent).not.toContain('条件を付けない場合は全員が対象です')
  const { fireEvent } = await import('@testing-library/react')
  fireEvent.click(help)
  await settle()
  expect(target.querySelector('[role="note"]')?.textContent).toContain('回数制限・同じ対象の数え方・受取人・倍率は引き継ぎます。')
  expect(target.querySelector('[role="note"]')?.textContent).toContain('開始・停止は一覧で行います。')
  const preview = view.host.querySelector('[data-line-preview-part="phone"]')!
  expect(preview.textContent).toContain('100 マイル')
  expect(preview.textContent).toContain('1,250 マイル')
  expect(preview.textContent).not.toMatch(/\{(?:awardedMiles|balance)\}/)
  expect(preview.querySelector('[class*="bubbleBody"]')?.textContent).toContain('100 マイル')
  expect(preview.textContent).toContain('見本のお店')
  expect(preview.textContent).toContain('10:00')
  expect(preview.querySelector('[data-preview-sample-note]')?.textContent).toBe('差し込んだ値は見本です')
  fireEvent.change(view.host.querySelector('input[aria-label="付与マイル"]')!, { target: { value: '11' } })
  await settle()
  fireEvent.click(Array.from(view.host.querySelectorAll('button')).find(b => b.textContent?.includes('下書きを保存'))!)
  await settle()
  expect(saveDraft).toHaveBeenCalledWith('rule-a', expect.objectContaining({ draft: expect.objectContaining({ notification: { enabled: true, messageTemplate: template } }) }))
  saveDraft.mockRestore()
})


describe('対象がない編集画面', () => {
  it('IDなしでも読み込みを終え、見出しと一覧への戻り先を表示する', async () => {
    fixture.id = ''
    await view.render(<V8EarningRuleEdit />)
    await settle()
    expect(fixture.pending).toHaveLength(0)
    expect(view.host.querySelector('h1')?.textContent).toContain('指定されていません')
    expect(view.host.querySelector('a[href="/mileage?tab=earning-rules"]')).not.toBeNull()
    expect(view.host.querySelector('[aria-busy="true"]')).toBeNull()
  })

  it('対象が見つからなくても見出しと一覧への戻り先を表示する', async () => {
    await view.render(<V8EarningRuleEdit />)
    await settle()
    fixture.pending[fixture.pending.length - 1].resolve(listOf())
    await settle()
    expect(view.host.querySelector('h1')?.textContent).toContain('見つかりません')
    expect(view.host.querySelector('a[href="/mileage?tab=earning-rules"]')).not.toBeNull()
    expect(view.host.querySelector('[aria-busy="true"]')).toBeNull()
  })

  it('アカウント未選択でも読み込み中で止まらず見出しを表示する', async () => {
    fixture.accountId = null
    fixture.id = ''
    await view.render(<V8EarningRuleEdit />)
    await settle()
    expect(view.host.querySelector('h1')?.textContent).toContain('指定されていません')
    expect(view.host.querySelector('[aria-busy="true"]')).toBeNull()

    fixture.id = 'rule-a'
    await view.render(<V8EarningRuleEdit />)
    await settle()
    expect(view.host.querySelector('h1, h2')?.textContent).toBe('たまる決めごとを編集')
    expect(view.host.textContent).toContain('LINEアカウントを選択してください')
    expect(view.host.querySelector('[aria-busy="true"]')).toBeNull()
  })
})


it('取得失敗は共通の見出し付きTargetMissingで表示し、再試行後は対象を編集できる', async () => {
  await view.render(<V8EarningRuleEdit />)
  await settle()
  fixture.pending[fixture.pending.length - 1].resolve({ success: false, error: 'offline' })
  await settle()
  expect(view.host.querySelector('[data-target-missing="error"]')).not.toBeNull()
  expect(view.host.querySelector('[data-list-state="error"]')).toBeNull()
  expect(view.host.querySelector('h1')?.textContent).toBe('たまる決めごとを読み込めませんでした')
  expect(view.host.querySelector('[role="alert"]')).not.toBeNull()
  expect(view.host.querySelector('input[aria-label="ルール名"]')).toBeNull()
  const { fireEvent } = await import('@testing-library/react')
  fireEvent.click(Array.from(view.host.querySelectorAll('button')).find(button => button.textContent?.includes('もう一度読み込む'))!)
  await settle()
  fixture.pending[fixture.pending.length - 1].resolve(listOf(rule('rule-a', '再取得したルール')))
  await settle()
  expect(view.host.querySelector<HTMLInputElement>('input[aria-label="ルール名"]')?.value).toBe('再取得したルール')
})


describe('編集権限のロック', () => {
  it.each(['owner', 'admin', 'viewer', 'staff', null] as const)('%s の閲覧専用・権限未確認では変更も保存要求も許可しない', async (role) => {
    verifiedStaffRole(role)
    if (role === 'owner' || role === 'admin') rememberStaffIdentity({ ...readStaffIdentity()!, readOnly: true })
    const { api } = await import('@/lib/api')
    const saveDraft = vi.spyOn(api.mileage, 'saveEarningRuleDraft').mockRejectedValue(new Error('unexpected write'))
    await view.render(<V8EarningRuleEdit />)
    await settle()
    fixture.pending.at(-1)!.resolve(listOf(rule('rule-a', 'Aのルール')))
    await settle()
    const { fireEvent } = await import('@testing-library/react')
    const name = view.host.querySelector<HTMLInputElement>('input[aria-label="ルール名"]')!
    expect(name.readOnly || name.disabled).toBe(true)
    const amount = view.host.querySelector<HTMLInputElement>('input[aria-label="付与マイル"]')!
    expect(amount.readOnly || amount.disabled).toBe(true)
    const save = Array.from(view.host.querySelectorAll('button')).find(b => b.textContent?.includes('下書きを保存'))!
    expect(save.disabled || save.getAttribute('aria-disabled') === 'true').toBe(true)
    if (role !== null) {
      expect(save.disabled).toBe(false)
      fireEvent.focus(save)
      await settle()
      const reasonId = save.getAttribute('aria-describedby')!
      expect(document.getElementById(reasonId)?.textContent).toBe(role === 'staff' ? PERMISSION_LOCK_REASON.manager : PERMISSION_LOCK_REASON.viewer)
    }
    fireEvent.change(name, { target: { value: '不正な変更' } })
    fireEvent.click(save)
    await settle()
    expect(saveDraft).not.toHaveBeenCalled()
    const conditionAdd = view.host.querySelector<HTMLButtonElement>('button[aria-label="いずれか条件のかたまりを足す"]')!
    expect(conditionAdd.disabled || conditionAdd.getAttribute('aria-disabled') === 'true').toBe(true)
    const choices = view.host.querySelectorAll<HTMLButtonElement>('[aria-label="付与のされ方"] button')
    for (const choice of choices) {
      expect(choice.disabled || choice.getAttribute('aria-disabled') === 'true').toBe(true)
      fireEvent.click(choice)
    }
    await settle()
    expect(choices[0].getAttribute('aria-pressed')).toBe('true')
    expect(choices[1].getAttribute('aria-pressed')).toBe('false')
    expect(view.host.querySelector<HTMLButtonElement>('button[aria-label="きっかけ"]')?.disabled || view.host.querySelector('button[aria-label="きっかけ"]')?.getAttribute('aria-disabled') === 'true').toBe(true)
    expect(view.host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled || view.host.querySelector('input[type="checkbox"]')?.getAttribute('aria-disabled') === 'true').toBe(true)
  })

  it('管理者が変更後に閲覧のみになると入力と保存がロックされる', async () => {
    const { api } = await import('@/lib/api')
    const saveDraft = vi.spyOn(api.mileage, 'saveEarningRuleDraft').mockRejectedValue(new Error('unexpected write'))
    await view.render(<V8EarningRuleEdit />)
    await settle()
    fixture.pending.at(-1)!.resolve(listOf(rule('rule-a', 'Aのルール')))
    await settle()
    const { fireEvent } = await import('@testing-library/react')
    fireEvent.change(view.host.querySelector('input[aria-label="ルール名"]')!, { target: { value: '変更済み' } })
    await settle()
    const save = Array.from(view.host.querySelectorAll('button')).find(b => b.textContent?.includes('下書きを保存'))!
    expect(save.disabled).toBe(false)
    const { act } = await import('react')
    await act(async () => { rememberStaffIdentity({ ...readStaffIdentity()!, readOnly: true }) })
    fireEvent.click(save)
    await settle()
    expect(save.getAttribute('aria-disabled')).toBe('true')
    expect(saveDraft).not.toHaveBeenCalled()
  })
})


it.each(['view_only', 'impersonation'] as const)('%sでも保存・入力をロックする', async (kind) => {
  if (kind === 'view_only') rememberStaffIdentity({ ...readStaffIdentity()!, roleBundle: 'view_only' })
  else rememberSessionSnapshot({ impersonation: { mode: 'read' } as OpsImpersonation })
  const { api } = await import('@/lib/api')
  const saveDraft = vi.spyOn(api.mileage, 'saveEarningRuleDraft').mockRejectedValue(new Error('unexpected write'))
  await view.render(<V8EarningRuleEdit />)
  await settle()
  fixture.pending.at(-1)!.resolve(listOf(rule('rule-a', 'Aのルール')))
  await settle()
  const { fireEvent } = await import('@testing-library/react')
  const save = Array.from(view.host.querySelectorAll('button')).find(b => b.textContent?.includes('下書きを保存'))!
  expect(save.getAttribute('aria-disabled')).toBe('true')
  expect(view.host.querySelector<HTMLInputElement>('input[aria-label="ルール名"]')!.readOnly).toBe(true)
  fireEvent.click(save)
  await settle()
  expect(saveDraft).not.toHaveBeenCalled()
})

it('競合の保存ボタンも、閲覧のみへ変わった時点でロックする', async () => {
  const { api, ApiError } = await import('@/lib/api')
  const saveDraft = vi.spyOn(api.mileage, 'saveEarningRuleDraft').mockRejectedValue(new ApiError(409, 'conflict'))
  await view.render(<V8EarningRuleEdit />)
  await settle()
  fixture.pending.at(-1)!.resolve(listOf(rule('rule-a', 'Aのルール')))
  await settle()
  const { fireEvent } = await import('@testing-library/react')
  fireEvent.change(view.host.querySelector('input[aria-label="ルール名"]')!, { target: { value: '変更済み' } })
  await settle()
  fireEvent.click(Array.from(view.host.querySelectorAll('button')).find(b => b.textContent?.includes('下書きを保存'))!)
  await settle()
  expect(saveDraft).toHaveBeenCalledTimes(1)
  const compare = Array.from(view.host.querySelectorAll('button')).find(b => b.textContent?.includes('比べてから保存'))!
  expect(compare).toBeDefined()
  const { act } = await import('react')
  await act(async () => { rememberStaffIdentity({ ...readStaffIdentity()!, readOnly: true }) })
  expect(compare.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(compare)
  await settle()
  expect(saveDraft).toHaveBeenCalledTimes(1)
})


it.each(['identity', 'session'] as const)('%sが描き直し直前に変わっても保存処理内で拒否する', async kind => {
  const { api } = await import('@/lib/api')
  const saveDraft = vi.spyOn(api.mileage, 'saveEarningRuleDraft').mockRejectedValue(new Error('unexpected write'))
  await view.render(<V8EarningRuleEdit />)
  await settle()
  fixture.pending.at(-1)!.resolve(listOf(rule('rule-a', 'Aのルール')))
  await settle()
  const { fireEvent } = await import('@testing-library/react')
  fireEvent.change(view.host.querySelector('input[aria-label="ルール名"]')!, { target: { value: '変更済み' } })
  await settle()
  const save = Array.from(view.host.querySelectorAll('button')).find(b => b.textContent?.includes('下書きを保存'))!
  expect(save.disabled).toBe(false)
  const { act } = await import('react')
  act(() => {
    if (kind === 'identity') rememberStaffIdentity({ ...readStaffIdentity()!, readOnly: true })
    else rememberSessionSnapshot({ impersonation: { mode: 'read' } as OpsImpersonation })
    save.click()
  })
  await settle()
  expect(saveDraft).not.toHaveBeenCalled()
})
