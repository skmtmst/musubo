// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Dialog from './dialog'
import TruncatedText, { compactUrl, TruncatedTextFocus } from './truncated-text'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('省略した文字の全文確認', () => {
  it('注意が必要な値でも、全文確認を保ち、通常の値に戻すと注意色を外す', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(180)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80)
    const { rerender } = render(<TruncatedText value="注意が必要な長い値" tone="warning" />)
    const text = screen.getByText('注意が必要な長い値')
    expect(text.getAttribute('data-text-tone')).toBe('warning')
    fireEvent.focus(text)
    expect(screen.getByRole('tooltip').textContent).toBe('注意が必要な長い値')
    fireEvent.keyDown(document, { key: 'Escape' })
    rerender(<TruncatedText value="いつもどおり" />)
    expect(screen.getByText('いつもどおり').hasAttribute('data-text-tone')).toBe(false)
  })
  it('URLは行き先を残し、乗せるとコピー元と同じ全文を表示する', () => {
    const value = 'https://example.com/campaign/2026/landing?source=line'
    render(<TruncatedText value={value} url />)
    const text = screen.getByText('https://example.com/…/landing')
    fireEvent.mouseEnter(text)
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe(value)
    expect(text.getAttribute('aria-describedby')).toBe(tip.id)
    expect(text.getAttribute('aria-label')).toBe(value)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('切れた名前をTabで全文確認でき、短い名前にはTab停止を増やさない', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(180)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80)
    const { rerender } = render(<TruncatedText value="長い項目の名前" />)
    await act(async () => { await Promise.resolve() })
    const text = screen.getByText('長い項目の名前')
    expect(text.tabIndex).toBe(0)
    expect(text.getAttribute('aria-label')).toBe('長い項目の名前')
    expect(text.title).toBe('長い項目の名前')
    fireEvent.focus(text)
    expect(screen.getByRole('tooltip').textContent).toBe('長い項目の名前')
    fireEvent.blur(text)
    expect(screen.queryByRole('tooltip')).toBeNull()
    vi.restoreAllMocks()
    rerender(<TruncatedText value="短い名前" />)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByText('短い名前').hasAttribute('tabindex')).toBe(false)
    expect(screen.getByText('短い名前').hasAttribute('aria-label')).toBe(false)
    expect(screen.getByText('短い名前').title).toBe('短い名前')
  })

  it('リンク中の名前は親リンクのfocusで確認し、Tab停止を重ねない', () => {
    const value = 'https://example.com/first/landing'
    render(<a href={value}><TruncatedText value={value} url /></a>)
    const link = screen.getByRole('link')
    expect(link.querySelector('[data-truncated-text]')?.hasAttribute('tabindex')).toBe(false)
    fireEvent.focus(link)
    expect(screen.getByRole('tooltip').textContent).toBe(value)
    expect(link.getAttribute('href')).toBe(value)
  })

  it('窓の中の全文はEscで吹き出しだけを閉じ、次のEscで窓を閉じる', () => {
    const cancel = vi.fn()
    render(<Dialog open title="確認" onCancel={cancel} onConfirm={() => {}}><TruncatedText value="https://example.com/first/landing" url /></Dialog>)
    fireEvent.mouseEnter(screen.getByText('https://example.com/…/landing'))
    expect(screen.getByRole('tooltip')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(cancel).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('短いURLやURL以外の文字を壊さない', () => {
    expect(compactUrl('https://example.com/landing')).toBe('https://example.com/landing')
    expect(compactUrl('通常の名前')).toBe('通常の名前')
  })
})

it('タグ幅専用の不可視コピーは測らず、表示する文字の全文確認を残す', async () => {
  const observe = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe = observe; unobserve() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(180)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80)
  try {
    render(<><span data-tag-overflow-measure="" aria-hidden="true" inert><TruncatedText value="不可視の名前" /></span><TruncatedText value="表示する長い名前" /></>)
    await act(async () => { await Promise.resolve() })
    expect(new Set(observe.mock.calls.map(([node]) => node))).toEqual(new Set([screen.getByText('表示する長い名前')]))
    expect(screen.getByText('不可視の名前').hasAttribute('tabindex')).toBe(false)
    const visible = screen.getByText('表示する長い名前')
    expect(visible.tabIndex).toBe(0)
    fireEvent.focus(visible)
    expect(screen.getByRole('tooltip').textContent).toBe('表示する長い名前')
  } finally { vi.unstubAllGlobals() }
})

it('全文を開く操作が別にある群は重複するTab停止を作らず、単独では戻す', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(180)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80)
  const value = '長いタグの名前'
  const { rerender } = render(<TruncatedTextFocus.Provider value={false}><TruncatedText value={value} /></TruncatedTextFocus.Provider>)
  await act(async () => { await Promise.resolve() })
  expect(screen.getByText(value).hasAttribute('tabindex')).toBe(false)
  expect(screen.getByText(value).title).toBe(value)
  fireEvent.mouseEnter(screen.getByText(value))
  expect(screen.getByRole('tooltip').textContent).toBe(value)
  fireEvent.keyDown(document, { key: 'Escape' })
  rerender(<TruncatedTextFocus.Provider value={true}><TruncatedText value={value} /></TruncatedTextFocus.Provider>)
  expect(screen.getByText(value).tabIndex).toBe(0)
})

describe('全文を別に渡す（fullText）', () => {
  it('表示は value のまま、文字そのものの吹き出しと読み上げに fullText を出す。渡さなければ今までどおり value', () => {
    const { rerender } = render(<TruncatedText value="そのほかの操作" fullText="そのほかの操作（future.unknown_action）" />)
    const text = screen.getByText('そのほかの操作')
    expect(text.getAttribute('title')).toBe('そのほかの操作（future.unknown_action）')
    expect(text.getAttribute('aria-label')).toBe('そのほかの操作（future.unknown_action）')
    rerender(<TruncatedText value="個人情報の表示" />)
    const plain = screen.getByText('個人情報の表示')
    expect(plain.getAttribute('title')).toBe('個人情報の表示')
    expect(plain.getAttribute('aria-label')).toBeNull()
  })
})

describe('全文を別に渡す（fullText）のキーボード操作', () => {
  it('省略していなくても、fullText があればキーボードで焦点を当てて吹き出しを開ける', () => {
    render(<TruncatedText value="そのほかの操作" fullText="そのほかの操作（future.unknown_action）" />)
    const text = screen.getByText('そのほかの操作')
    expect(text.getAttribute('tabindex')).toBe('0')
    act(() => { text.focus() })
    expect(document.activeElement).toBe(text)
    expect(screen.getByRole('tooltip').textContent).toBe('そのほかの操作（future.unknown_action）')
    act(() => { text.blur() })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('fullText を渡さず省略もしていないときは、今までどおり焦点を当てず吹き出しも開かない', () => {
    render(<TruncatedText value="個人情報の表示" />)
    const text = screen.getByText('個人情報の表示')
    expect(text.getAttribute('tabindex')).toBeNull()
    act(() => { fireEvent.focus(text) })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
