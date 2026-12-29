// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import type { StaffMember } from '@line-crm/shared'

const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

const identity = vi.hoisted(() => ({ current: { accountScope: 'all', role: 'owner' } as Partial<StaffMember> }))
vi.mock('@/lib/staff-identity-state', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/staff-identity-state')>(),
  readStaffIdentity: () => identity.current,
  subscribeStaffIdentity: () => () => {},
}))

import { Tabs } from '@/components/shared/tabs'
import { UNSAVED_ACTION_EVENT } from '@/lib/unsaved-action'
import { takeInquiry } from './inquiry'
import { MusubotWidget } from './widget'
import { QuietBoundary } from './quiet-boundary'

const show = (props: Partial<React.ComponentProps<typeof MusubotWidget>> = {}) => render(<MusubotWidget surface="desktop" screen="/broadcasts" away={false} {...props} />)
const open = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'むすぼんに聞く' }))
  await screen.findByText(/でよくある質問/)
}
const askAbout = (question: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: '質問' }), { target: { value: question } })
  fireEvent.click(screen.getByRole('button', { name: '聞く' }))
}
/** 読み取れない言葉を聞き、話のまとまりにも無いと答える。 */
const askUnknown = async () => {
  askAbout('ぬぬぬ')
  await screen.findByText('うまく読み取れませんでした。何の話ですか？')
  fireEvent.click(screen.getByRole('button', { name: 'どれもちがう' }))
}

beforeEach(() => {
  push.mockClear()
  identity.current = { accountScope: 'all', role: 'owner' }
  window.localStorage.clear()
  window.sessionStorage.clear()
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('むすぼんに聞く', () => {
  it('初回の位置を測る前だけ印を付け、測定後は呼び出せる', () => {
    const initial = document.createElement('div')
    initial.innerHTML = renderToString(<MusubotWidget surface="desktop" screen="/broadcasts" away={false} />)
    expect(initial.querySelector('[data-musubot]')?.hasAttribute('data-unplaced')).toBe(true)
    show()
    expect(document.querySelector('[data-musubot]')?.hasAttribute('data-unplaced')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'むすぼんに聞く' }))
    expect(screen.getByRole('textbox', { name: '質問' })).toBeTruthy()
  })

  it('初回の測定に失敗した時は押せない姿を残さず、開いている画面を守る', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const measure = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockImplementation(() => { throw new Error('測定の失敗') })
    try {
      render(<><input aria-label="書きかけ" defaultValue="途中" /><QuietBoundary><MusubotWidget surface="desktop" screen="/broadcasts" away={false} /></QuietBoundary></>)
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: '書きかけ' }).value).toBe('途中')
      expect(document.querySelector('[data-musubot]')).toBeNull()
    } finally {
      measure.mockRestore()
      vi.mocked(console.error).mockRestore()
    }
  })

  it('開くと、いまの画面のよくある質問が出て、選ぶと用意した回答が返る', async () => {
    show()
    await open()
    const options = screen.getByRole('log').querySelectorAll('button')
    expect(options.length).toBeGreaterThan(0)
    fireEvent.click(options[0])
    expect(await screen.findByRole('button', { name: '解決した' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '解決した' }))
    expect(screen.getByText('よかった！')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'まだ解決しない' })).toBeNull()
  })

  it('どの話か決まらない時は、言い切らずに3つまでの候補を見せ、違えば何の話かを聞く', async () => {
    show()
    await open()
    askAbout('メニューを変えたい')
    expect(await screen.findByText('近いのは、どれですか？')).toBeTruthy()
    const options = [...screen.getByRole('log').querySelectorAll('button')]
    expect(options.length).toBeLessThanOrEqual(4)
    expect(options.at(-1)?.textContent).toBe('どれもちがう')
    const shown = options.map((option) => option.textContent)
    fireEvent.click(options.at(-1)!)
    expect(await screen.findByText('何の話ですか？')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'メニュー・フォーム' }))
    expect(await screen.findByText(/の中で近いのは、どれですか？/)).toBeTruthy()
    const next = [...screen.getByRole('log').querySelectorAll('button')].map((option) => option.textContent)
    expect(next).toHaveLength(6)
    expect(next.slice(0, -1).filter((label) => shown.includes(label))).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'どれもちがう' }))
    expect(await screen.findByRole('button', { name: 'お問い合わせページを開く' })).toBeTruthy()
  })

  it('読み取れない時は、答えを作らずに何の話かを聞き、それでも無ければ聞いた内容を持って問い合わせページへ進む', async () => {
    show()
    await open()
    await askUnknown()
    fireEvent.click(await screen.findByRole('button', { name: 'お問い合わせページを開く' }))
    expect(push).toHaveBeenCalledWith('/hq/support')
    expect(takeInquiry()).toEqual({ subject: 'ぬぬぬ', body: '開いていた画面：一斉配信\n聞いたこと：ぬぬぬ' })
    expect(takeInquiry()).toBeNull()
  })

  it('問い合わせページを開けない担当者には、渡す文を出す', async () => {
    identity.current = { accountScope: 'assigned' as StaffMember['accountScope'] }
    show()
    await open()
    await askUnknown()
    expect(await screen.findByRole('button', { name: '問い合わせの文をコピーする' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'お問い合わせページを開く' })).toBeNull()
  })

  it('閲覧だけの人には、送れないページではなく、渡す文を出す', async () => {
    identity.current = { accountScope: 'all', role: 'admin', readOnly: true }
    show()
    await open()
    await askUnknown()
    expect(await screen.findByRole('button', { name: '問い合わせの文をコピーする' })).toBeTruthy()
  })

  it('問い合わせへ進むのを途中でやめたら、内容を残さない', async () => {
    const stay = (event: Event) => event.preventDefault()
    window.addEventListener(UNSAVED_ACTION_EVENT, stay)
    show()
    await open()
    await askUnknown()
    fireEvent.click(await screen.findByRole('button', { name: 'お問い合わせページを開く' }))
    window.removeEventListener(UNSAVED_ACTION_EVENT, stay)
    expect(push).not.toHaveBeenCalled()
    expect(takeInquiry()).toBeNull()
    expect(screen.getByRole('button', { name: 'お問い合わせページを開く' })).toBeTruthy()
  })

  it('問い合わせページを開いている時は、移らずに1度だけ渡す', async () => {
    show({ screen: '/hq/support' })
    await open()
    await askUnknown()
    fireEvent.click(await screen.findByRole('button', { name: 'お問い合わせページを開く' }))
    expect(push).not.toHaveBeenCalled()
    expect(takeInquiry()?.subject).toBe('ぬぬぬ')
    fireEvent.click(screen.getByRole('button', { name: 'むすぼんに聞く' }))
    expect(screen.queryByRole('button', { name: 'お問い合わせページを開く' })).toBeNull()
  })

  it('答えを選んだ後も、キーボードで続けられる', async () => {
    show()
    await open()
    const log = screen.getByRole('log')
    fireEvent.click(log.querySelectorAll('button')[0])
    expect(document.activeElement).toBe(log)
    fireEvent.keyDown(log, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'むすぼんに聞く' }))
  })

  it('小さくたたんでも、会話は残る', async () => {
    show()
    await open()
    await askUnknown()
    await screen.findByRole('button', { name: 'お問い合わせページを開く' })
    fireEvent.click(screen.getByRole('button', { name: '小さくたたむ' }))
    expect(screen.queryByRole('log')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '会話の続きを開く' }))
    expect(screen.getByText('ぬぬぬ')).toBeTruthy()
  })

  it('しまうと右はしの印だけになり、次に開いた時も覚えている', async () => {
    const view = show()
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'しまう' }))
    view.unmount()
    show()
    expect(screen.queryByRole('button', { name: 'むすぼんに聞く' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'むすぼんを呼ぶ' }))
    expect(await screen.findByRole('log')).toBeTruthy()
  })

  it('出さない画面へ移って戻っても、会話は残る', async () => {
    const view = show()
    await open()
    await askUnknown()
    await screen.findByRole('button', { name: 'お問い合わせページを開く' })
    view.rerender(<MusubotWidget surface="desktop" screen="/rich-menus" away />)
    expect(document.querySelector('[data-musubot]')).toBeNull()
    view.rerender(<MusubotWidget surface="desktop" screen="/broadcasts" away={false} />)
    expect(screen.getByText('ぬぬぬ')).toBeTruthy()
  })

  it('はじめの設定ガイドが出ている間は隠れる', async () => {
    show()
    expect(screen.getByRole('button', { name: 'むすぼんに聞く' })).toBeTruthy()
    const guide = document.createElement('div')
    guide.setAttribute('role', 'region')
    guide.setAttribute('aria-label', 'はじめの設定ガイド')
    await act(async () => { document.body.append(guide) })
    await waitFor(() => expect(document.querySelector('[data-musubot]')).toBeNull())
    await act(async () => { guide.remove() })
    await waitFor(() => expect(document.querySelector('[data-musubot]')).not.toBeNull())
  })
})

describe.each(['desktop', 'phone'] as const)('リッチメッセージの画面には出さない（%s）', (surface) => {
  const isShown = () => document.querySelector('[data-musubot]') !== null
  const tabs = (current: string) => <Tabs label="種類" items={['メッセージ', 'リッチメッセージ', 'リッチビデオ'].map((label) => ({ label, count: 3, current: label === current, onClick: () => {} }))} />
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('一覧のタブを開いている間だけ隠れ、ほかのタブに戻すとまた出る', async () => {
    show({ surface, screen: '/templates' })
    const list = render(tabs('メッセージ'))
    expect(isShown()).toBe(true)
    list.rerender(tabs('リッチメッセージ'))
    await waitFor(() => expect(isShown()).toBe(false))
    list.rerender(tabs('リッチビデオ'))
    await waitFor(() => expect(isShown()).toBe(true))
  })

  it.each([
    ['作る・直す窓', '<div role="dialog"><input id="te-rich-name"></div>'],
    ['統括の詳細', '<dl><dt>種類</dt><dd>リッチメッセージ</dd></dl>'],
  ])('%sが出ている間は隠れる', async (_name, content) => {
    show({ surface, screen: '/broadcasts/new' })
    expect(isShown()).toBe(true)
    const part = document.createElement('div')
    part.innerHTML = content
    await act(async () => { document.body.append(part) })
    await waitFor(() => expect(isShown()).toBe(false))
    await act(async () => { part.remove() })
    await waitFor(() => expect(isShown()).toBe(true))
  })

  it.each(['/templates?tab=rich_message', '/templates/edit?kind=rich_message', '/hq/templates?kind=rich_message'])('%s は、中身が出る前から出さない', (address) => {
    window.history.replaceState(null, '', address)
    show({ surface, screen: address.split('?')[0] })
    expect(isShown()).toBe(false)
  })
})

describe('画面のボタンを指して聞く', () => {
  // 選んだ直後は、続けて押した分を捨てている。次の試験へ持ちこさない。
  const pressesHeard = () => new Promise((resolve) => { window.setTimeout(resolve, 550) })
  afterEach(pressesHeard)
  const pageButton = (label: string) => {
    const main = document.createElement('main')
    const button = document.createElement('button')
    button.textContent = label
    main.append(button)
    document.body.append(main)
    return button
  }
  /** 本物のブラウザと同じ順で返す。むすぼんの覆いも、その外側の枠も、下のボタンより上にある。 */
  const putUnder = (element: Element) => {
    document.elementsFromPoint = () => [...[...document.querySelectorAll('[data-musubot], [data-musubot] *')].reverse(), element]
  }
  const startPointing = async () => {
    show()
    await open()
    fireEvent.click(screen.getByRole('button', { name: '画面のボタンを聞く' }))
  }

  it('指したボタンは押されず、説明だけが出る', async () => {
    const send = pageButton('かんたんに送る')
    const pressed = vi.fn()
    send.addEventListener('click', pressed)
    putUnder(send)
    await startPointing()
    fireEvent.click(screen.getByTestId('musubot-cover'), { clientX: 10, clientY: 10 })
    const log = await screen.findByRole('log')
    expect(await within(log).findByText('「かんたんに送る」は何のボタン？')).toBeTruthy()
    expect(await within(log).findByRole('button', { name: '解決した' })).toBeTruthy()
    expect(pressed).not.toHaveBeenCalled()
  })

  it('続けて2回押しても、2回目は下のボタンへ届かない', async () => {
    const send = pageButton('かんたんに送る')
    const pressed = vi.fn()
    send.addEventListener('click', pressed)
    putUnder(send)
    await startPointing()
    fireEvent.click(screen.getByTestId('musubot-cover'), { clientX: 10, clientY: 10 })
    expect(screen.queryByTestId('musubot-cover')).toBeNull()
    fireEvent.click(send)
    expect(pressed).not.toHaveBeenCalled()
    await waitFor(() => {
      fireEvent.click(send)
      expect(pressed).toHaveBeenCalled()
    })
  })

  it('行に出ているお客さまの名前や言葉は、問い合わせに書かない', async () => {
    const row = pageButton('見本花子 昨日の施術のことで')
    putUnder(row)
    await startPointing()
    fireEvent.click(screen.getByTestId('musubot-cover'), { clientX: 10, clientY: 10 })
    const go = await screen.findByRole('button', { name: 'お問い合わせページを開く' })
    await pressesHeard()
    fireEvent.click(go)
    expect(JSON.stringify(takeInquiry())).not.toMatch(/花子|施術/)
  })

  it('キーボードで選んでいるボタンも、押さずに説明する', async () => {
    const send = pageButton('かんたんに送る')
    const pressed = vi.fn()
    send.addEventListener('keydown', pressed)
    await startPointing()
    send.focus()
    expect(fireEvent.keyDown(send, { key: 'Enter' })).toBe(false)
    expect(pressed).not.toHaveBeenCalled()
    expect(await screen.findByText('「かんたんに送る」は何のボタン？')).toBeTruthy()
  })

  it('説明の無いボタンは、無いと言って問い合わせへ案内する', async () => {
    const unknown = pageButton('まだ説明の無い新しいボタン')
    putUnder(unknown)
    await startPointing()
    fireEvent.click(screen.getByTestId('musubot-cover'), { clientX: 10, clientY: 10 })
    expect(await screen.findByText(/このボタンの説明は、まだ用意できていません/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'お問い合わせページを開く' })).toBeTruthy()
  })

  it('Esc で会話に戻る', async () => {
    await startPointing()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(await screen.findByRole('log')).toBeTruthy()
  })
})
