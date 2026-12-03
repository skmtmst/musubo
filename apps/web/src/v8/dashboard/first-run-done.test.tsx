// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const net = vi.hoisted(() => ({
  progress: vi.fn(), dismiss: vi.fn(), starterSet: vi.fn(), starterItems: vi.fn(),
  /* ガイドの進み具合はサーバーが正本。この窓の試験では読み書きさせない。 */
  guideGet: vi.fn(() => Promise.resolve({ data: null })), guidePut: vi.fn(() => Promise.resolve({ data: null })),
}))
vi.mock('@/lib/api', () => ({ api: { gettingStarted: { get: net.progress, dismiss: net.dismiss, guide: { get: net.guideGet, put: net.guidePut } } } }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { starterSet: net.starterSet, starterItems: net.starterItems } }))
vi.mock('@/components/shared/list-navigation', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/shared/list-navigation')>(),
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props}>{children}</a>,
}))
import { setTestReducedMotion } from '@/test-utils/reduced-motion'
import { buildStepsFromApi } from '@/v8/settings/public/steps/index'
import { stepsForStyle } from '@/v8/settings/public/getting-started-steps/index'
import { FirstRunDoneDialog, doneRows, elapsedText } from './first-run-done'
import { useFirstMessageArrived, useFirstSteps, waitingForFirstMessage } from './first-steps'

const KEYS = ['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage'] as const
const steps = (states: Partial<Record<(typeof KEYS)[number], 'todo' | 'done'>>) =>
  buildStepsFromApi(KEYS.map((key) => ({ key, state: states[key] ?? 'done', href: `/${key}`, reason: null })))

beforeEach(() => {
  vi.clearAllMocks()
  setTestReducedMotion(true)
  document.documentElement.dataset.theme = 'v8'
})
afterEach(() => { cleanup(); delete document.documentElement.dataset.theme })

describe('最初の1通が届いた時の窓', () => {
  it('「済み」に変わったのをその画面で見た時だけ開き、開いた時にもう済みなら開かない', () => {
    const { result, rerender } = renderHook(({ list, id }) => useFirstMessageArrived(id, list, true), { initialProps: { list: steps({ firstMessage: 'done' }), id: 'a' } })
    expect(result.current.arrived).toBe(false)
    rerender({ list: steps({ firstMessage: 'done' }), id: 'a' })
    expect(result.current.arrived).toBe(false)
    rerender({ list: steps({ firstMessage: 'todo' }), id: 'b' })
    rerender({ list: steps({ firstMessage: 'todo' }), id: 'b' })
    expect(result.current.arrived).toBe(false)
    rerender({ list: steps({ firstMessage: 'done' }), id: 'b' })
    expect(result.current.arrived).toBe(true)
    act(() => result.current.dismiss())
    expect(result.current.arrived).toBe(false)
  })

  it('別のアカウントへ移った時の「まだ→済み」は数えない', () => {
    const { result, rerender } = renderHook(({ list, id }) => useFirstMessageArrived(id, list, true), { initialProps: { list: steps({ firstMessage: 'todo' }), id: 'a' } })
    rerender({ list: steps({ firstMessage: 'done' }), id: 'b' })
    expect(result.current.arrived).toBe(false)
  })

  it('最初の1通だけでは開かず、残りの段もすべて済んだ時に開く', () => {
    const { result, rerender } = renderHook(({ list }) => useFirstMessageArrived('a', list, true), { initialProps: { list: steps({ firstMessage: 'todo', scenario: 'todo' }) } })
    rerender({ list: steps({ scenario: 'todo' }) })
    expect(result.current.arrived).toBe(false)
    rerender({ list: steps({}) })
    expect(result.current.arrived).toBe(true)
  })

  it('スタイル変更時は以前の進捗を完了の変化と見なさない', () => {
    const { result, rerender } = renderHook(({ style, list }) => useFirstMessageArrived('a', list, true, style), { initialProps: { style: 'standard' as 'standard' | 'restaurant', list: steps({ firstMessage: 'todo' }) } })
    rerender({ style: 'restaurant', list: steps({}) })
    expect(result.current.arrived).toBe(false)
    rerender({ style: 'restaurant', list: steps({ firstMessage: 'todo' }) })
    rerender({ style: 'restaurant', list: steps({}) })
    expect(result.current.arrived).toBe(true)
  })

  it('5項目のスタイルも表示された項目がすべて済めば完了する', () => {
    const five = (pending: boolean) => steps(pending ? { firstMessage: 'todo' } : {}).filter(step => step.key !== 'scenario')
    const { result, rerender } = renderHook(({ list }) => useFirstMessageArrived('a', list, true), { initialProps: { list: five(true) } })
    expect(result.current.arrived).toBe(false)
    rerender({ list: five(false) })
    expect(result.current.arrived).toBe(true)
  })

  it('友だち追加の時の配信が済んで最初の1通がまだの時だけ「待っている」', () => {
    expect(waitingForFirstMessage(steps({ firstMessage: 'todo' }))).toBe(true)
    expect(waitingForFirstMessage(steps({ friendAdd: 'todo', firstMessage: 'todo' }))).toBe(false)
    expect(waitingForFirstMessage(steps({}))).toBe(false)
  })

  it('閲覧のみは状態を読まず（サーバーが断るため）、権限がない形で返し、自動の読み直しと窓を出さない', async () => {
    net.progress.mockResolvedValue({success:true,data:{steps:KEYS.map(key=>({key,state:key==='firstMessage'?'todo':'done',href:'/getting-started',reason:null})),firstRun:null,starter:null}})
    const timer = vi.spyOn(window,'setInterval')
    const { result } = renderHook(() => useFirstSteps('a', 'viewer', { qrOpen: true }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(result.current.summary).toBeNull()
    expect(result.current.status).toBe('error')
    expect((result.current.error as { status?: number } | null)?.status).toBe(403)
    expect(net.progress).not.toHaveBeenCalled()
    expect(timer.mock.calls.filter(([, delay]) => delay === 10_000)).toHaveLength(0)
    timer.mockRestore()
    expect(result.current.arrived).toBe(false)
  })

  it('入った物は種類ごとに 1 行で、動いている・止めている・入れなかったを分ける', () => {
    const rows = doneRows(
      [{ kind: 'template' }, { kind: 'friend_add_rule' }, { kind: 'rich_menu' }, { kind: 'automation' }, { kind: 'booking_menu' }, { kind: 'dashboard' }],
      [{ kind: 'template', status: null }, { kind: 'friend_add_rule', status: 'published' }, { kind: 'rich_menu', status: 'draft' }, { kind: 'automation', status: 'draft' }],
    )
    expect(rows.map((row) => [row.label, row.badge.text])).toEqual([
      ['リッチメニュー', '止めています'],
      ['テンプレート', '入っています'],
      ['オートメーション', '止めています'],
      ['予約メニュー', '入れなかった（あとで）'],
      ['友だち追加の決まり', '動いています'],
    ])
  })

  it('開始からの時間は Worker の分をそのまま使い、60 分を超えたら時間と分にする', () => {
    expect(elapsedText(8)).toBe('開始から 8 分')
    expect(elapsedText(60)).toBe('開始から 60 分')
    expect(elapsedText(75)).toBe('開始から 1 時間 15 分')
    expect(elapsedText(null)).toBeNull()
  })

  it('窓は入った物と次にやることを出し、閉じても帯の記憶（dismiss）は呼ばない', async () => {
    net.starterSet.mockResolvedValue({ success: true, data: { definition: { items: [{ key: 'menu', kind: 'rich_menu', name: 'メニュー' }] } } })
    net.starterItems.mockResolvedValue({ success: true, data: { items: [{ target_id: 'r1', key: 'menu', kind: 'rich_menu', status: 'draft', is_sample: 1, draftRevision: null, name: 'メニュー' }] } })
    const onClose = vi.fn()
    const list = steps({ attributes: 'todo', scenario: 'todo' })
    const progress = { style: 'restaurant' as const, steps: { attributes: { complete: false }, friendAdd: { complete: true }, scenario: { complete: false } } }
    const displayed = stepsForStyle(list, 'restaurant', progress)
    render(<FirstRunDoneDialog accountId="a" style="restaurant" minutes={8} steps={displayed} progress={progress} onClose={onClose} />)
    expect(screen.getByRole('dialog', { name: '最初の 1 通が届きました' })).toBeTruthy()
    expect(screen.getByText('開始から 8 分')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('止めています')).toBeTruthy())
    expect(screen.queryByText(/読まれ/)).toBeNull()
    const next = screen.getAllByRole('link', { name: '開く' }).map((link) => link.getAttribute('href'))
    expect(next).toEqual(['/?guide=richMenu', '/restaurant-test/tables', '/restaurant-test/google?tab=hours', '/restaurant-test/inventory', '/restaurant-test/line-followup'])
    expect(screen.queryByText('コースとメニューを登録する')).toBeNull()
    expect(next).toHaveLength(5)
    for (const button of screen.getAllByRole('button', { name: '閉じる' })) fireEvent.click(button)
    expect(onClose).toHaveBeenCalled()
    expect(net.dismiss).not.toHaveBeenCalled()
  })
})

it('共通の進捗を使いながら最初の1通を監視し、完了後も同じ結果を表示する', async () => {
  const { GuideSharedProvider } = await import('@/v8/onboarding/public/guide-shared/index')
  const setWatch = vi.fn()
  const run = { status: 'ready', steps: steps({ firstMessage: 'todo' }), refresh: vi.fn(), reload: vi.fn(), watchExpired: false, rewatch: vi.fn() }
  const progress = { status: 'ready', progress: null, reload: vi.fn() }
  const makeValue = () => ({ guide: null, summary: null, setup: { accountId: 'a', run, progress, setWatch } })
  const { result, rerender } = renderHook(({ value }) => useFirstSteps('a', 'owner', { style: 'standard' }), {
    initialProps: { value: makeValue() },
    wrapper: ({ children }) => <GuideSharedProvider value={makeValue() as never}>{children}</GuideSharedProvider>,
  })
  await waitFor(() => expect(setWatch).toHaveBeenCalledWith(expect.any(Symbol), true))
  expect(result.current.summary).not.toBeNull()
  expect(net.progress).not.toHaveBeenCalled()
  run.steps = steps({})
  rerender({ value: makeValue() })
  await waitFor(() => expect(result.current.summary?.steps.find(step => step.key === 'firstMessage')?.done).toBe(true))
  expect(net.progress).not.toHaveBeenCalled()
})
