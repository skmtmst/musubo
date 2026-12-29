// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStyle } from '@line-crm/shared'
import { setTestReducedMotion } from '@/test-utils/reduced-motion'
import StyleSetupWizard from './wizard'
import StyleChoiceStep, { STYLE_NOT_READY_REASON, STYLE_READY, StyleChoiceStatus } from './style-choice-step'
import { STYLE_EXPERIENCE_SCRIPT } from './style-experience-player'
import { STYLE_CHOICES, styleLabel, type StyleState } from './model'

const calls = vi.hoisted(() => ({ save: vi.fn(), closed: vi.fn(), choose: vi.fn() }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: {
  save: calls.save, activate: vi.fn(),
  starterSet: vi.fn(async () => ({ success: true, data: { definition: { items: [] }, preview: [] } })),
  starterItems: vi.fn(async () => ({ success: true, data: { items: [] } })),
} }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a', accounts: [{id:'a',name:'Test store'}], selectedAccount: {id:'a',name:'Test store'} }) }))
vi.mock('@/hooks/use-account-style', () => ({ accountStyleUpdated: vi.fn() }))
vi.mock('./use-wizard', async (original) => {
  const actual = await original<typeof import('./use-wizard')>()
  return { ...actual, useWizard: (...args: Parameters<typeof actual.useWizard>) => {
    const wizard = actual.useWizard(...args)
    return { ...wizard, chooseStyle: (style: AccountStyle) => { calls.choose(style); wizard.chooseStyle(style) } }
  } }
})
vi.mock('@/components/shared/list-navigation', async (original) => ({
  ...(await original<object>()),
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props}>{children}</a>,
  useListNavigationRouter: () => ({ push: vi.fn() }),
}))

const pending: StyleState = { style: 'standard', styleSelected: false, styleMode: 'later', shouldPromptStyleSelection: true, version: 3, answers: {} }
const group = () => screen.getByRole('group', { name: '見るスタイル' })
const view = (style: AccountStyle) => fireEvent.click(within(group()).getByRole('button', { name: new RegExp(`^${styleLabel(style)}`) }))
const viewing = () => within(group()).getAllByRole('button').find((button) => button.getAttribute('aria-pressed') === 'true')?.textContent

beforeEach(() => {
  vi.clearAllMocks()
  setTestReducedMotion(true)
  document.documentElement.dataset.theme = 'v8'
  calls.save.mockResolvedValue({ success: true, data: { version: 4 } })
})
afterEach(() => { cleanup(); delete document.documentElement.dataset.theme })

describe('スタイルを選ぶ画面（共通節 S）', () => {
  it('台本のスタイルは 7 つで、表示名は styleTerm の V01 と同じ', () => {
    expect(STYLE_EXPERIENCE_SCRIPT.order).toEqual(['restaurant', 'salon', 'consult', 'lesson', 'hotel', 'standard', 'ec'])
    for (const choice of STYLE_CHOICES) expect(STYLE_EXPERIENCE_SCRIPT.styles[choice.value].label).toBe(choice.label)
    for (const style of STYLE_EXPERIENCE_SCRIPT.order) expect(STYLE_EXPERIENCE_SCRIPT.styles[style].can).toHaveLength(3)
  })

  it('開いた直後は上部の見出しへ焦点を置き、切り替えだけでは保存しない', async () => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: '飲食店でできること' })))
    const dialog = screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })
    expect(dialog.querySelectorAll('[data-style-switcher]')).toHaveLength(1)
    expect(dialog.querySelector('[data-window-body]')?.contains(group())).toBe(false)
    expect(within(group()).getAllByRole('button')).toHaveLength(7)
    for (const style of STYLE_EXPERIENCE_SCRIPT.order) {
      view(style)
      expect(screen.getByRole('heading', { name: `${styleLabel(style)}でできること` })).toBeTruthy()
      expect(viewing()).toBe(styleLabel(style))
    }
    expect(calls.save).not.toHaveBeenCalled()
  })

  it('スクロールした状態でスタイルを切り替えると、本文の先頭へ戻る', () => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    const dialog = screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })
    const body = dialog.querySelector<HTMLElement>('[data-window-body]')!
    body.scrollTop = 180
    expect(body.scrollTop).toBe(180)
    view('consult')
    expect(body.scrollTop).toBe(0)
  })

  it('見る・選ぶでは保存せず、［次へ］の先の保存で選んだスタイルだけを送る', async () => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    expect(viewing()).toBe(styleLabel('restaurant'))
    view('standard')
    fireEvent.click(screen.getByRole('button', { name: 'このスタイルにする' }))
    view('restaurant')
    expect(screen.getByText(`選んでいるスタイル：${styleLabel('standard')}`).getAttribute('role')).toBe('status')
    expect(screen.getByRole('button', { name: 'このスタイルにする' })).toBeTruthy()
    expect(calls.save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '次へ' }))
    await screen.findByRole('dialog', { name: '最初のリッチメニューを選ぶ' })
    expect(calls.save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '途中保存して閉じる' }))
    await waitFor(() => expect(calls.save).toHaveBeenCalledTimes(1))
    expect(calls.save.mock.calls[0][1]).toMatchObject({ expectedVersion: 3, style: 'standard' })
  })

  it('選ぶまで［次へ］は押せず、帯は「まだ選んでいません」', () => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    expect(screen.getByText('まだ選んでいません').getAttribute('role')).toBe('status')
    expect(screen.getByText('スタイルを選んでください')).toBeTruthy()
    const next = screen.getByRole('button', { name: '次へ' }) as HTMLButtonElement
    expect(next.disabled).toBe(true)
    fireEvent.click(next)
    expect(screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeTruthy()
    expect(calls.save).not.toHaveBeenCalled()
  })

  /* 押せる保存。実際の画面はスタイルだけを変える窓（?setup=0）で、［保存する］がアカウントのスタイルを保存する。 */
  it('スタイルだけを変える窓：選ぶ前でも［保存する］を押せ、閲覧タブではなく［このスタイルにする］へ赤枠と焦点を合わせ、選択確定で解消して保存できる', async () => {
    calls.save.mockResolvedValue({ success: true, data: {} })
    const missingLine = () => document.querySelector('[role="alert"][data-missing-input]')
    render(<StyleSetupWizard accountId="a" state={pending} styleOnly onClose={calls.closed} />)
    expect(screen.getByText('まだ選んでいません').getAttribute('role')).toBe('status')
    const save = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    expect(missingLine()).toBeNull()
    expect(group().getAttribute('data-invalid')).toBeNull()
    expect(chooseButton().getAttribute('data-invalid')).toBeNull()
    await act(async () => { fireEvent.click(save) })
    expect(calls.save).not.toHaveBeenCalled()
    expect(calls.closed).not.toHaveBeenCalled()
    expect(missingLine()?.textContent).toBe('保存できません。スタイルを入れてください。')
    /* 閲覧を切り替えるタブは赤枠にせず、選択を確定する［このスタイルにする］へ赤枠と焦点を合わせる。 */
    expect(group().getAttribute('data-invalid')).toBeNull()
    expect(chooseButton().getAttribute('data-invalid')).toBe('true')
    expect(chooseButton().hasAttribute('aria-invalid')).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(chooseButton()))

    /* 準備中で選べないスタイルを見ている時は押せない［このスタイルにする］を赤くせず、切り替え側へ赤枠を出し、選べるタブへ戻すと［このスタイルにする］が赤枠になる。 */
    view('salon')
    expect(screen.getByText('まだ選んでいません').getAttribute('role')).toBe('status')
    expect(calls.choose).not.toHaveBeenCalled()
    expect(missingLine()?.textContent).toBe('保存できません。スタイルを入れてください。')
    expect(chooseButton().disabled).toBe(true)
    expect(chooseButton().getAttribute('data-invalid')).toBeNull()
    expect(group().getAttribute('data-invalid')).toBe('true')
    await act(async () => { fireEvent.click(save) })
    await waitFor(() => expect(group().contains(document.activeElement)).toBe(true))
    expect((document.activeElement as HTMLElement).tagName).toBe('BUTTON')
    view('standard')
    expect(screen.getByText('まだ選んでいません').getAttribute('role')).toBe('status')
    expect(group().getAttribute('data-invalid')).toBeNull()
    expect(chooseButton().getAttribute('data-invalid')).toBe('true')

    /* ［このスタイルにする］で選択を確定すると不足表示も赤枠も消え、別のタブを見ても赤枠は出ず保存できる。 */
    fireEvent.click(chooseButton())
    expect(screen.getByText('選んでいるスタイル：標準').getAttribute('role')).toBe('status')
    expect(missingLine()).toBeNull()
    expect(group().getAttribute('data-invalid')).toBeNull()
    view('restaurant')
    expect(chooseButton().getAttribute('data-invalid')).toBeNull()
    expect(chooseButton().hasAttribute('aria-invalid')).toBe(false)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
    await waitFor(() => expect(calls.save).toHaveBeenCalledTimes(1))
    expect(calls.save.mock.calls[0][1]).toMatchObject({ expectedVersion: 3, style: 'standard' })
  })

  it('スタイルだけを変える窓：640px以下で上部の切り替えタブが非表示でも非表示ボタンへ焦点を当てず［このスタイルにする］へ移る', async () => {
    render(<StyleSetupWizard accountId="a" state={pending} styleOnly onClose={calls.closed} />)
    const switcherRoot = document.getElementById('style-choice-switcher')!
    const segmentsWrap = switcherRoot.firstElementChild as HTMLElement
    segmentsWrap.style.display = 'none'
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
    await waitFor(() => expect(document.activeElement).toBe(chooseButton()))
    expect(segmentsWrap.contains(document.activeElement)).toBe(false)
  })

  it('保存済みのスタイルを最初に見せ、選んだ印を付ける', () => {
    render(<StyleSetupWizard accountId="a" state={{ ...pending, style: 'ec', styleSelected: true, styleMode: 'configured' }} onClose={calls.closed} />)
    expect(viewing()).toContain(styleLabel('ec'))
    expect(within(group()).getByRole('button', { name: `${styleLabel('ec')}（選んでいます）` })).toBeTruthy()
    expect(screen.getByText('選んでいます')).toBeTruthy()
  })

  it('左右の矢印で 6 つを移れ、hover では変わらない', () => {
    function Subject() {
      const [style, setStyle] = useState<AccountStyle>('restaurant')
      return <StyleChoiceStep viewing={style} onView={setStyle} chosen={null} onChoose={vi.fn()} />
    }
    render(<Subject />)
    const first = within(group()).getAllByRole('button')[0]
    fireEvent.mouseEnter(within(group()).getAllByRole('button')[3])
    expect(viewing()).toBe(styleLabel('restaurant'))
    for (const style of ['salon', 'consult', 'lesson', 'hotel', 'standard', 'ec', 'restaurant'] as const) {
      fireEvent.keyDown(first, { key: 'ArrowRight' })
      expect(viewing()).toBe(styleLabel(style))
    }
    fireEvent.keyDown(first, { key: 'ArrowLeft' })
    expect(viewing()).toBe(styleLabel('ec'))
  })

  it('見本の枠はスタイルを切り替えても同じ枠のまま動画だけ替わり、数のカードを出さない', () => {
    const { rerender } = render(<StyleChoiceStep viewing="salon" onView={vi.fn()} chosen={null} onChoose={vi.fn()} />)
    const frame = screen.getByRole('region', { name: '見本' })
    const before = frame.className
    expect(frame.querySelector('video')?.getAttribute('src')).toBe('/onboarding/style-demos/salon.mp4')
    expect(frame.querySelector('[data-pane="kpis"]')).toBeNull()
    expect(frame.querySelector('[data-pane="phone"]')).toBeNull()
    rerender(<StyleChoiceStep viewing="restaurant" onView={vi.fn()} chosen={null} onChoose={vi.fn()} />)
    expect(screen.getByRole('region', { name: '見本' })).toBe(frame)
    expect(frame.className).toBe(before)
    expect(frame.querySelector('video')?.getAttribute('src')).toBe('/onboarding/style-demos/restaurant.mp4')
    expect(frame.querySelector('[data-pane="kpis"]')).toBeNull()
    expect(frame.querySelector('[data-pane="phone"]')).toBeNull()
  })

  it('「できること」と動画の見本を同じ並びの箱に入れ、詳しく見るの1ページ目も同じ構造にする', () => {
    const { container } = render(<StyleChoiceStep viewing="restaurant" onView={vi.fn()} chosen={null} onChoose={vi.fn()} />)
    const showcase = container.querySelector('[data-style-choice-showcase]')
    expect(showcase).not.toBeNull()
    expect(showcase?.contains(screen.getByRole('heading', { name: '飲食店でできること' }))).toBe(true)
    expect(showcase?.contains(screen.getByRole('region', { name: '見本' }))).toBe(true)
    expect(showcase?.querySelector('video')?.getAttribute('src')).toBe('/onboarding/style-demos/restaurant.mp4')
    expect(showcase?.querySelector('[data-pane="kpis"]')).toBeNull()
    expect(showcase?.querySelector('[data-pane="phone"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
    const demoShowcase = container.querySelector('[data-style-demo-showcase]')
    expect(demoShowcase).not.toBeNull()
    expect(demoShowcase?.querySelector('ul')).not.toBeNull()
    expect(demoShowcase?.querySelector('video')?.getAttribute('src')).toBe('/onboarding/style-demos/restaurant.mp4')
  })

  it('帯の 1 行は見ているスタイルではなく選んでいるスタイルを言う', () => {
    render(<StyleChoiceStatus chosen="consult" />)
    expect(screen.getByRole('status').textContent).toBe(`選んでいるスタイル：${styleLabel('consult')}`)
  })

  it('はじめの質問のスタイル選びではデモ動画を表示し、数のカードを出さない', () => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    const frame = screen.getByRole('region', { name: '見本' })
    const expectedFiles: Record<AccountStyle, string> = {
      restaurant: '/onboarding/style-demos/restaurant.mp4',
      salon: '/onboarding/style-demos/salon.mp4',
      consult: '/onboarding/style-demos/consultation.mp4',
      lesson: '/onboarding/style-demos/lesson.mp4',
      hotel: '/onboarding/style-demos/hotel.mp4',
      standard: '/onboarding/style-demos/standard.mp4',
      ec: '/onboarding/style-demos/ec.mp4',
    }
    for (const style of STYLE_EXPERIENCE_SCRIPT.order) {
      view(style)
      const video = frame.querySelector('video')
      expect(video).not.toBeNull()
      expect(video?.getAttribute('src')).toBe(expectedFiles[style])
      expect(frame.querySelector('[data-pane="kpis"]')).toBeNull()
      expect(frame.textContent).not.toMatch(/対応待ち|空席|稼働率|今日の予約/)
    }
  })

  it('はじめの質問のスタイル選びで動画の読み込みに失敗しても、数のカードを出さず静止画と再試行を出す', () => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    const frame = screen.getByRole('region', { name: '見本' })
    const video = frame.querySelector('video')!
    expect(video).not.toBeNull()
    fireEvent.error(video)
    expect(frame.querySelector('video')).toBeNull()
    expect(frame.querySelector('[data-pane="kpis"]')).toBeNull()
    expect(frame.textContent).not.toMatch(/対応待ち|空席|稼働率|今日の予約/)
    const img = frame.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('/onboarding/style-demos/restaurant.jpg')
    expect(within(frame).getByText('動画を読み込めませんでした')).toBeTruthy()
    fireEvent.click(within(frame).getByRole('button', { name: 'もう一度' }))
    const retried = frame.querySelector('video')
    expect(retried).not.toBeNull()
    expect(retried?.getAttribute('src')).toBe('/onboarding/style-demos/restaurant.mp4')
  })

  it('詳しく見るの1ページ目でもデモ動画を表示し、数のカードを出さない', () => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
    const demo = screen.getByRole('region', { name: '飲食店のデモ' })
    const video = demo.querySelector('video')
    expect(video).not.toBeNull()
    expect(video?.getAttribute('src')).toBe('/onboarding/style-demos/restaurant.mp4')
    expect(demo.querySelector('[data-pane="kpis"]')).toBeNull()
    expect(demo.textContent).not.toMatch(/対応待ち|今日の予約/)
    fireEvent.error(video!)
    expect(demo.querySelector('[data-pane="kpis"]')).toBeNull()
    expect(demo.querySelector('img')?.getAttribute('src')).toBe('/onboarding/style-demos/restaurant.jpg')
    expect(within(demo).getByText('動画を読み込めませんでした')).toBeTruthy()
  })
})

it('窓上部のスタイル切り替えから Escape を押すとデモだけ閉じる', async () => {
  render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
  fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
  const styleButton = within(group()).getByRole('button', { name: '標準' })
  styleButton.focus()
  fireEvent.keyDown(styleButton, { key: 'Escape' })
  expect(screen.getByRole('button', { name: '詳しく見る' })).toBeTruthy()
  expect(screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeTruthy()
  expect(calls.closed).not.toHaveBeenCalled()
})

it('窓の唯一の閉じるボタンはデモから選択画面へ戻し、選択操作は下の帯に置く', () => {
  render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
  fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
  const dialog = screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })
  expect(within(dialog).getAllByRole('button', { name: '閉じる' })).toHaveLength(1)
  const previous = within(dialog).getByRole('button', { name: '前のページ' })
  expect(previous.closest('[data-dialog-actions]')).toBeTruthy()
  expect(previous.getAttribute('aria-disabled')).toBe('true')
  previous.focus()
  fireEvent.click(previous)
  expect(document.activeElement).toBe(previous)
  expect(within(dialog).getByRole('button', { name: 'このスタイルにする' })).toBeTruthy()
  expect(within(dialog).getByRole('button', { name: '次のページ' })).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
  expect(screen.getByRole('button', { name: '詳しく見る' })).toBeTruthy()
  expect(calls.closed).not.toHaveBeenCalled()
})


it('はじめの質問のデモで選ぶと、選択を渡し選択済みボタンへ焦点を移す', async () => {
  render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
  fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
  const dialog = screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })
  const action = within(dialog).getByRole('button', { name: 'このスタイルにする' })
  expect(action.closest('[data-dialog-actions]')).toBeTruthy()
  fireEvent.click(action)
  expect(calls.choose).toHaveBeenCalledExactlyOnceWith('restaurant')
  const selected = within(dialog).getByRole('button', { name: '選んでいます' })
  await waitFor(() => expect(document.activeElement).toBe(selected))
  expect(within(dialog).getByText('選んでいるスタイル：飲食店')).toBeTruthy()
})

it.each(STYLE_READY.flatMap(style => [0, 1, 2, 3, 4].map(page => ({ style, page }))))('$style の $page ページからスタイルを選べる', ({ style, page }) => {
  render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
  view(style)
  fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
  for (let index = 0; index < page; index++) fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
  fireEvent.click(screen.getByRole('button', { name: 'このスタイルにする' }))
  expect(calls.choose).toHaveBeenCalledExactlyOnceWith(style)
  expect(calls.save).not.toHaveBeenCalled()
})

it.each(STYLE_EXPERIENCE_SCRIPT.order)('%s の最後のページにそのスタイルのメニューを表示する', style => {
  render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
  view(style)
  fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
  for (let page = 0; page < 4; page++) fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
  const guide = within(screen.getByRole('region', { name: '見本から始める案内' }))
  for (const item of STYLE_EXPERIENCE_SCRIPT.styles[style].richMenu ?? []) expect(guide.getByText(item.label)).toBeTruthy()
  expect(calls.choose).not.toHaveBeenCalled()
})

it('メニューの見本が空の場合は案内を表示する', () => {
  const script = STYLE_EXPERIENCE_SCRIPT.styles.ec
  const original = script.richMenu
  try {
    script.richMenu = []
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    view('ec')
    fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
    for (let page = 0; page < 4; page++) fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
    expect(screen.getByText('メニューの内容を確認できません。')).toBeTruthy()
  } finally { script.richMenu = original }
})

it('ECの注文と未返信の見本を確認する', () => {
  render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
  view('ec')
  fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
  for (let page = 0; page < 3; page++) fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
  const section = within(screen.getByRole('region', { name: '注文のあとの見本' }))
  expect(section.getByText('今日の注文 5件')).toBeTruthy()
  const rows = section.getAllByRole('listitem')
  expect(rows.map(row => Number(row.textContent?.match(/(\d+)件/)?.[1]))).toEqual([2, 1, 2])
  expect(rows.reduce((sum, row) => sum + Number(row.textContent?.match(/(\d+)件/)?.[1]), 0)).toBe(5)
  expect(section.getByText('お問い合わせ・未返信 1件')).toBeTruthy()
  expect(section.getByText('見本 あかり さま・届き日のご相談')).toBeTruthy()
})


it.each(['standard', 'ec'] as const)('%s のデモに予約の言葉を出さない', style => {
  render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
  view(style)
  fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
  for (let index = 0; index < 5; index++) {
    const dialog = screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })
    expect(dialog.textContent).not.toContain('予約')
    if (index < 4) fireEvent.click(within(dialog).getByRole('button', { name: '次のページ' }))
  }
})

const NOT_READY = STYLE_EXPERIENCE_SCRIPT.order.filter(style => !STYLE_READY.includes(style))
const chooseButton = () => screen.getByRole('button', { name: 'このスタイルにする' }) as HTMLButtonElement

describe('作り込んであるスタイルだけを選べる', () => {
  it('選べるのは標準と飲食店で、見る切り替えの 7 つはどれも見られる', () => {
    expect([...STYLE_READY].sort()).toEqual(['restaurant', 'standard'])
    expect(NOT_READY).toEqual(['salon', 'consult', 'lesson', 'hotel', 'ec'])
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    for (const button of within(group()).getAllByRole('button')) expect((button as HTMLButtonElement).disabled).toBe(false)
  })

  it.each(NOT_READY)('%s は見本を見られるが、［このスタイルにする］は押せず理由を添える', async style => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    view(style)
    expect(viewing()).toContain(styleLabel(style))
    expect(screen.getByRole('heading', { name: `${styleLabel(style)}でできること` }).parentElement?.textContent).toContain('準備中')
    expect(chooseButton().disabled).toBe(true)
    expect(document.getElementById(chooseButton().getAttribute('aria-describedby') ?? '')?.textContent).toBe(STYLE_NOT_READY_REASON)
    fireEvent.click(chooseButton())
    fireEvent.click(screen.getByRole('button', { name: '詳しく見る' }))
    expect(screen.getByRole('region', { name: `${styleLabel(style)}のデモ` })).toBeTruthy()
    expect(chooseButton().disabled).toBe(true)
    expect(document.getElementById(chooseButton().getAttribute('aria-describedby') ?? '')?.textContent).toBe(STYLE_NOT_READY_REASON)
    fireEvent.click(chooseButton())
    expect(calls.choose).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })).getByRole('button', { name: '閉じる' }))
    expect((screen.getByRole('button', { name: '次へ' }) as HTMLButtonElement).disabled).toBe(true)
    expect(calls.save).not.toHaveBeenCalled()
  })

  it.each(STYLE_READY)('%s は選べ、準備中の札も理由も出さない', style => {
    render(<StyleSetupWizard accountId="a" state={pending} onClose={calls.closed} />)
    view(style)
    expect(screen.getByRole('heading', { name: `${styleLabel(style)}でできること` }).parentElement?.textContent).not.toContain('準備中')
    expect(screen.queryByText(STYLE_NOT_READY_REASON)).toBeNull()
    fireEvent.click(chooseButton())
    expect(calls.choose).toHaveBeenCalledExactlyOnceWith(style)
    expect((screen.getByRole('button', { name: '次へ' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('今のスタイルが準備中のスタイルのとき', () => {
  const ecStore: StyleState = { ...pending, style: 'ec', styleSelected: true, styleMode: 'configured' }

  it('今のスタイルを最初に見せて「今のスタイル」と分かり、何も変えずに保存すると保存せず閉じる', async () => {
    render(<StyleSetupWizard accountId="a" state={ecStore} styleOnly onClose={calls.closed} />)
    expect(viewing()).toContain(styleLabel('ec'))
    const head = screen.getByRole('heading', { name: `${styleLabel('ec')}でできること` }).parentElement!
    expect(head.textContent).toContain('今のスタイル')
    expect(screen.getByText(`選んでいるスタイル：${styleLabel('ec')}`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(calls.closed).toHaveBeenCalledExactlyOnceWith(false))
    expect(calls.save).not.toHaveBeenCalled()
  })

  it('選び直せるのは標準と飲食店と今のスタイルで、ほかの準備中のスタイルは選べない', async () => {
    render(<StyleSetupWizard accountId="a" state={ecStore} styleOnly onClose={calls.closed} />)
    view('salon')
    expect(chooseButton().disabled).toBe(true)
    view('restaurant')
    fireEvent.click(chooseButton())
    view('ec')
    expect(chooseButton().disabled).toBe(false)
    fireEvent.click(chooseButton())
    view('standard')
    fireEvent.click(chooseButton())
    expect(calls.choose.mock.calls.map(([style]) => style)).toEqual(['restaurant', 'ec', 'standard'])
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(calls.save).toHaveBeenCalledExactlyOnceWith('a', { expectedVersion: 3, style: 'standard' }))
  })
})

describe('スタイル選択済みの6スタイルと未選択の店の初期表示・保存', () => {
  it.each(['standard', 'restaurant', 'salon', 'consult', 'lesson', 'ec'] as const)(
    '%s が保存済みの店は、そのスタイルが選ばれた状態で開き「まだ選んでいません」を出さない',
    async style => {
      const saved: StyleState = { ...pending, style, styleSelected: true, styleMode: 'configured', shouldPromptStyleSelection: false }
      render(<StyleSetupWizard accountId="a" state={saved} styleOnly onClose={calls.closed} />)
      expect(viewing()).toContain(styleLabel(style))
      expect(screen.getByText(`選んでいるスタイル：${styleLabel(style)}`).getAttribute('role')).toBe('status')
      expect(screen.queryByText('まだ選んでいません')).toBeNull()
      expect(within(group()).getByRole('button', { name: `${styleLabel(style)}（選んでいます）` })).toBeTruthy()
      const head = screen.getByRole('heading', { name: `${styleLabel(style)}でできること` }).parentElement!
      expect(head.textContent).toContain('今のスタイル')
      expect(screen.getByText('選んでいます')).toBeTruthy()
      const saveButton = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
      expect(saveButton.disabled).toBe(false)
      // 別タブを見ても選んでいるスタイル表示は変わらない
      view(style === 'salon' ? 'standard' : 'salon')
      expect(screen.getByText(`選んでいるスタイル：${styleLabel(style)}`).getAttribute('role')).toBe('status')
      // 変更せず保存すると API を呼ばず閉じる
      fireEvent.click(saveButton)
      await waitFor(() => expect(calls.closed).toHaveBeenCalledExactlyOnceWith(false))
      expect(calls.save).not.toHaveBeenCalled()
    },
  )

  it('まだ決めていない店（style=standard・未選択）は「まだ選んでいません」を出し、標準を選んで保存すると保存 API を呼ぶ', async () => {
    render(<StyleSetupWizard accountId="a" state={pending} styleOnly onClose={calls.closed} />)
    expect(screen.getByText('まだ選んでいません').getAttribute('role')).toBe('status')
    expect(within(group()).queryByRole('button', { name: /（選んでいます）/ })).toBeNull()
    /* 選ぶ前も押せるが、押しても保存しない。 */
    const save = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    await act(async () => { fireEvent.click(save) })
    expect(calls.save).not.toHaveBeenCalled()
    view('standard')
    fireEvent.click(chooseButton())
    expect(screen.getByText('選んでいるスタイル：標準').getAttribute('role')).toBe('status')
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(calls.save).toHaveBeenCalledExactlyOnceWith('a', { expectedVersion: 3, style: 'standard' }))
    await waitFor(() => expect(calls.closed).toHaveBeenCalledExactlyOnceWith(true))
  })
})
