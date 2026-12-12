// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Profiler } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import TagOverflow from './tag-overflow'
import TagPill from './tag-pill'

// Isolate TagOverflow commits from the closed dialog's own lifecycle.
// Opening the real dialog and its actions are covered in list-row-rules.test.tsx.
vi.mock('./dialog', () => ({ default: () => null }))

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('分類0件では空の段も計測対象も作らず、追加・全削除・再追加を反映する', async () => {
  vi.stubGlobal('ResizeObserver', undefined)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500)
  const { container, rerender } = render(<TagOverflow>{[null, false, []]}</TagOverflow>)
  expect(container.childElementCount).toBe(0)
  const tags = <TagOverflow><span>VIP</span><span>会員</span></TagOverflow>
  rerender(tags)
  await act(async () => { await Promise.resolve() })
  expect(container.querySelector('[data-tag-overflow]')?.textContent).toContain('VIP会員')
  rerender(<TagOverflow>{[]}</TagOverflow>)
  expect(container.childElementCount).toBe(0)
  rerender(tags)
  await act(async () => { await Promise.resolve() })
  expect(container.querySelectorAll('[data-tag-overflow] > span:not([aria-hidden])')).toHaveLength(2)
})

it('最初の札が縮む境界幅でも、通常の8px間隔で収まる1件と+2を保つ', async () => {
  vi.stubGlobal('ResizeObserver', undefined)
  let available = 215
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => available)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: this.tagName === 'BUTTON' ? 40 : 80, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  const originalComputed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const style = originalComputed(element)
    return element.hasAttribute('data-tag-overflow') ? {
      columnGap: element.querySelector(':scope > [data-shrink]') ? '6px' : '8px',
      getPropertyValue: (name: string) => name === '--tpl-tag-overflow-gap' ? '8px' : style.getPropertyValue(name),
    } as CSSStyleDeclaration : style
  })
  const { container } = render(<TagOverflow><span>VIP</span><span>会員</span><span>常連</span></TagOverflow>)
  await act(async () => { await Promise.resolve() })
  expect(container.querySelectorAll('[data-tag-overflow] > span:not([aria-hidden])')).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'すべてのタグ（ほか2件）' })).toBeTruthy()
  for (const [width, expected] of [[216, 2], [215, 1], [215, 1]]) {
    available = width
    await act(async () => { window.dispatchEvent(new Event('resize')); await Promise.resolve() })
    expect(container.querySelectorAll('[data-tag-overflow] > span:not([aria-hidden])')).toHaveLength(expected)
    expect(screen.getByRole('button', { name: `すべてのタグ（ほか${3 - expected}件）` })).toBeTruthy()
  }
})

it('1札も自然幅で入らない列は先頭と+2を描き、同じ実測値で再コミットしない', async () => {
  vi.stubGlobal('ResizeObserver', undefined)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: this.tagName === 'BUTTON' ? 40 : 80, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  const committed = vi.fn()
  const { container } = render(<Profiler id="tags" onRender={committed}><TagOverflow><span>VIP</span><span>会員</span><span>常連</span></TagOverflow></Profiler>)
  await act(async () => { await Promise.resolve() })
  expect(container.querySelectorAll('[data-tag-overflow] > span:not([aria-hidden])')).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'すべてのタグ（ほか2件）' })).toBeTruthy()
  const count = committed.mock.calls.length
  await act(async () => { window.dispatchEvent(new Event('resize')); await Promise.resolve() })
  expect(committed).toHaveBeenCalledTimes(count)
})

it.each([{ count: 0 }, { count: 3, maxVisible: 0 }, { count: 3, maxVisible: 1 }])('空・上限を守って初回を描く（$count件、上限$maxVisible）', async ({ count, maxVisible }) => {
  vi.stubGlobal('ResizeObserver', undefined)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500)
  const { container } = render(<TagOverflow maxVisible={maxVisible}>{Array.from({ length: count }, (_, i) => <span key={i}>{`タグ${i}`}</span>)}</TagOverflow>)
  await act(async () => { await Promise.resolve() })
  expect(container.querySelectorAll('[data-tag-overflow] > span:not([aria-hidden])')).toHaveLength(Math.min(count, maxVisible ?? count))
})
it('サイズ通知を使えない環境でも、列幅の変更後は全件と+Nを確認できる', async () => {
  vi.stubGlobal('ResizeObserver', undefined)
  let available = 220
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => available)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: this.tagName === 'BUTTON' ? 40 : 80, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  render(<TagOverflow><TagPill name="VIP" /><TagPill name="会員" /></TagOverflow>)
  await act(async () => { await Promise.resolve() })
  expect(screen.queryByRole('button', { name: /すべてのタグ/ })).toBeNull()
  available = 100
  await act(async () => { window.dispatchEvent(new Event('resize')); await Promise.resolve() })
  expect(screen.getByRole('button', { name: 'すべてのタグ（ほか1件）' })).toBeTruthy()
})
it('列幅の通知では自然幅を再利用し、タグ変更後の全件と+Nを保つ', async () => {
  let available = 220
  const observers: ResizeObserverCallback[] = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { observers.push(callback) }
    observe() {} unobserve() {} disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => available)
  const measured = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.parentElement?.getAttribute('aria-hidden') === 'true' && this.tagName === 'SPAN') measured()
    return { width: this.tagName === 'BUTTON' ? 40 : 80, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  const { container, rerender } = render(<TagOverflow><TagPill name="VIP" /><TagPill name="会員" /></TagOverflow>)
  await act(async () => { await Promise.resolve() })
  expect(screen.queryByRole('button', { name: /すべてのタグ/ })).toBeNull()
  measured.mockClear()
  available = 100
  await act(async () => {
    const host = container.querySelector('[data-tag-overflow]')!
    for (let i = 0; i < 4; i++) observers[0]([{ target: host } as ResizeObserverEntry], {} as ResizeObserver)
    await Promise.resolve()
  })
  expect(measured).not.toHaveBeenCalled()
  // 1つも自然幅で入らなくても先頭は省略で残し、ほかの件数と全件への入口を保つ。
  expect(screen.getByRole('button', { name: 'すべてのタグ（ほか1件）' }).textContent).toBe('+1')
  expect(container.querySelectorAll('[data-tag-overflow] > span:not([aria-hidden])')).toHaveLength(1)
  available = 300
  rerender(<TagOverflow><TagPill name="VIP" /><TagPill name="会員" /><TagPill name="常連" /></TagOverflow>)
  await act(async () => { await Promise.resolve() })
  expect(measured).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('button', { name: /すべてのタグ/ })).toBeNull()
  expect([...container.querySelector('[data-tag-overflow]')!.children].filter(el => el.getAttribute('aria-hidden') !== 'true').map(el => el.textContent)).toEqual(['VIP', '会員', '常連'])
})

it('見本のサイズ・フォント適用・同数のタグ変更では自然幅を更新し、解除後は測らない', async () => {
  const observers: ResizeObserverCallback[] = []
  const fonts = new EventTarget()
  let fontStatus = 'loading'
  let ready: () => void = () => {}
  const fontReady = new Promise<void>((resolve) => { ready = resolve })
  Object.defineProperties(fonts, { status: { get: () => fontStatus }, ready: { value: fontReady } })
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  const addFontListener = vi.spyOn(fonts, 'addEventListener')
  const removeFontListener = vi.spyOn(fonts, 'removeEventListener')
  const watched: { targets: Element[]; disconnect: ReturnType<typeof vi.fn> }[] = []
  vi.stubGlobal('ResizeObserver', class {
    targets: Element[] = []
    disconnect = vi.fn()
    constructor(callback: ResizeObserverCallback) { observers.push(callback); watched.push(this) }
    observe(target: Element) { this.targets.push(target) }
    unobserve() {}
  })
  let naturalWidth = 60
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(180)
  const measured = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.parentElement?.hasAttribute('data-tag-overflow-measure')) measured()
    return { width: this.tagName === 'BUTTON' ? 40 : naturalWidth, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  try {
    const { container, rerender, unmount } = render(<TagOverflow><TagPill name="VIP" /><TagPill name="会員" /></TagOverflow>)
    const flush = () => act(async () => { await Promise.resolve() })
    await flush()
    expect(measured).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: /すべてのタグ/ })).toBeNull()
    measured.mockClear()
    naturalWidth = 100
    await act(async () => {
      const sample = container.querySelector('[data-tag-overflow-measure]')!
      observers[0]([{ target: sample } as ResizeObserverEntry], {} as ResizeObserver)
      await Promise.resolve()
    })
    expect(measured).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'すべてのタグ（ほか1件）' }).textContent).toBe('+1')
    measured.mockClear()
    naturalWidth = 60
    await act(async () => { fontStatus = 'loaded'; ready(); await fontReady })
    expect(measured).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: /すべてのタグ/ })).toBeNull()
    measured.mockClear()
    naturalWidth = 110
    await act(async () => { fonts.dispatchEvent(new Event('loadingdone')); await Promise.resolve() })
    expect(measured).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'すべてのタグ（ほか1件）' }).textContent).toBe('+1')
    measured.mockClear()
    naturalWidth = 50
    rerender(<TagOverflow><TagPill name="新しいタグ" /><TagPill name="再訪" /></TagOverflow>)
    await flush()
    expect(measured).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: /すべてのタグ/ })).toBeNull()
    expect(container.querySelector('[data-tag-overflow]')?.textContent).toContain('新しいタグ')
    measured.mockClear()
    const tagObservers = watched.filter((observer) => observer.targets.some((target) => target.hasAttribute('data-tag-overflow-measure')))
    const notifyTag = observers[watched.indexOf(tagObservers.at(-1)!)]
    unmount()
    await act(async () => { fonts.dispatchEvent(new Event('loadingdone')); notifyTag([], {} as ResizeObserver); await Promise.resolve() })
    expect(measured).not.toHaveBeenCalled()
    expect(tagObservers).toHaveLength(1)
    for (const observer of tagObservers) expect(observer.disconnect).toHaveBeenCalledOnce()
    expect(addFontListener).toHaveBeenCalledOnce()
    expect(removeFontListener).toHaveBeenCalledOnce()
    expect(removeFontListener).toHaveBeenCalledWith('loadingdone', addFontListener.mock.calls[0][1])
  } finally {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  }
})

it.each(['parent', 'initial-size'])('%sでタグの自然幅を二重に走査せず、中身が変わったら再計測する', async (trigger) => {
  const callbacks: ResizeObserverCallback[] = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback) }
    observe() {} unobserve() {} disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(220)
  const measured = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.parentElement?.hasAttribute('data-tag-overflow-measure')) measured()
    return { width: this.hasAttribute('data-tag-overflow-measure') ? 160 : this.tagName === 'BUTTON' ? 40 : 80, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  const tags = (second = '会員', large = false) => <TagOverflow><TagPill name="VIP" /><TagPill name={second} size={large ? 'md' : 'sm'} /></TagOverflow>
  const { container, rerender } = render(tags())
  await act(async () => { await Promise.resolve() })
  expect(measured).toHaveBeenCalledTimes(2)
  measured.mockClear()
  const samples = container.querySelector('[data-tag-overflow-measure]')!
  if (trigger === 'initial-size') await act(async () => {
    callbacks[0]([{ target: samples, borderBoxSize: [{ inlineSize: 160, blockSize: 0 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver)
    await Promise.resolve()
  })
  rerender(tags())
  await act(async () => { await Promise.resolve() })
  expect(measured).not.toHaveBeenCalled()
  rerender(tags('新しいタグ'))
  await act(async () => { await Promise.resolve() })
  expect(measured).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[data-tag-overflow]')?.textContent).toContain('新しいタグ')
  measured.mockClear()
  rerender(tags('新しいタグ', true))
  await act(async () => { await Promise.resolve() })
  expect(measured).toHaveBeenCalledTimes(2)
})

it('+Nをマウスと焦点で読むと全タグ名が出て、Escで閉じる', async () => {
  const { container } = render(<TagOverflow maxVisible={0}><TagPill name="名前を途中で切らない長いタグ" /><TagPill name="常連" /></TagOverflow>)
  const more = screen.getByRole('button', { name: 'すべてのタグ（ほか2件）' })
  fireEvent.mouseEnter(more)
  expect(screen.getByRole('tooltip').textContent).toBe('名前を途中で切らない長いタグ、常連')
  fireEvent.mouseLeave(more)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.focus(more)
  expect(document.getElementById(more.getAttribute('aria-describedby') ?? '')?.textContent).toContain('常連')
  fireEvent.keyDown(more, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
  expect(container.querySelectorAll('[data-tag-overflow] > span:not([aria-hidden])')).toHaveLength(0)
})

it('同一の表の同じ列では既知の札幅を再利用し、列幅やフォントの変化で更新する', async () => {
  const observers: ResizeObserverCallback[] = []
  const fonts = new EventTarget()
  Object.defineProperties(fonts, { status: { value: 'loaded' }, ready: { value: Promise.resolve() } })
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { observers.push(callback) }
    observe() {} unobserve() {} disconnect() {}
  })
  let available = 220
  let tagWidth = 80
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => available)
  const measured = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.parentElement?.hasAttribute('data-tag-overflow-measure')) measured(this.textContent)
    return { width: this.tagName === 'BUTTON' ? 40 : tagWidth, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  try {
    const tableView = (rows: string[][]) => (
      <table>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              <td>名前{rowIndex}</td>
              <td><TagOverflow>{row.map((name) => <TagPill key={name} name={name} size="sm" />)}</TagOverflow></td>
            </tr>
          ))}
        </tbody>
      </table>
    )
    const initialRows = [
      ['定期便', '会員', '常連'],
      ['定期便', '会員', '常連'],
      ['定期便', '常連', '新規'],
    ]
    const { container } = render(tableView(initialRows))
    await act(async () => { await Promise.resolve() })
    // 4種類の札（定期便・会員・常連・新規）だけを1度ずつ測り、重複する札は再走査しない。
    expect(measured).toHaveBeenCalledTimes(4)
    expect(screen.getAllByRole('button', { name: 'すべてのタグ（ほか1件）' })).toHaveLength(3)

    measured.mockClear()
    available = 300
    await act(async () => {
      const hosts = [...container.querySelectorAll('[data-tag-overflow]')]
      observers[0](hosts.map((target) => ({ target } as ResizeObserverEntry)), {} as ResizeObserver)
      await Promise.resolve()
    })
    expect(measured).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /すべてのタグ/ })).toBeNull()

    measured.mockClear()
    tagWidth = 120
    await act(async () => {
      fonts.dispatchEvent(new Event('loadingdone'))
      await Promise.resolve()
    })
    expect(measured).toHaveBeenCalledTimes(4)
    expect(screen.getAllByRole('button', { name: 'すべてのタグ（ほか1件）' })).toHaveLength(3)
  } finally {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  }
})

it.each([true, false])('同じ列で内側の幅が違う器（300pxと100px）を並べ、同数のタグを差し替えても各器の幅で判定する（ResizeObserver=%s）', async (withResizeObserver) => {
  const observers: ResizeObserverCallback[] = []
  if (withResizeObserver) {
    vi.stubGlobal('ResizeObserver', class {
      targets: Element[] = []
      constructor(callback: ResizeObserverCallback) { observers.push(callback) }
      observe(target: Element) { this.targets.push(target) }
      unobserve() {}
      disconnect() {}
    })
  } else {
    vi.stubGlobal('ResizeObserver', undefined)
  }
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    const wrapper = this.closest<HTMLElement>('[data-box-width]')
    return wrapper ? Number(wrapper.dataset.boxWidth) : 0
  })
  const measured = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.parentElement?.hasAttribute('data-tag-overflow-measure')) measured(this.textContent)
    return { width: this.hasAttribute('data-tag-overflow-measure') ? 256 : this.tagName === 'BUTTON' ? 40 : 80, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  const originalComputed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const style = originalComputed(element)
    return element.hasAttribute('data-tag-overflow') ? {
      columnGap: '8px',
      getPropertyValue: (name: string) => name === '--tpl-tag-overflow-gap' ? '8px' : style.getPropertyValue(name),
    } as CSSStyleDeclaration : style
  })
  const view = (reverseFirst: boolean) => (
    <table>
      <tbody>
        {[300, 100].map((boxWidth, rowIndex) => {
          const labels = rowIndex === 0 && reverseFirst ? ['見本 丙丙', '見本 乙乙', '見本 甲甲'] : ['見本 甲甲', '見本 乙乙', '見本 丙丙']
          return (
            <tr key={rowIndex}>
              <td>
                <div data-box-width={boxWidth} style={{ width: boxWidth }}>
                  <TagOverflow>{labels.map((name) => <TagPill key={name} name={name} size="sm" />)}</TagOverflow>
                </div>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
  const { container, rerender } = render(view(false))
  await act(async () => { await Promise.resolve() })
  if (withResizeObserver && observers[0]) {
    const hosts = [...container.querySelectorAll<HTMLElement>('[data-tag-overflow]')]
    await act(async () => {
      observers[0](hosts.map((target) => ({ target, contentRect: { width: target.clientWidth } } as unknown as ResizeObserverEntry)), {} as ResizeObserver)
      await Promise.resolve()
    })
  }
  const readHosts = () => [...container.querySelectorAll<HTMLElement>('[data-tag-overflow]')].map((host) => ({
    shown: host.querySelectorAll(':scope > span:not([aria-hidden])').length,
    more: host.querySelector(':scope > button:not([aria-hidden])')?.textContent ?? null,
  }))
  expect(readHosts()).toEqual([
    { shown: 3, more: null },
    { shown: 1, more: '+2' },
  ])
  expect(measured).toHaveBeenCalledTimes(3)

  measured.mockClear()
  rerender(view(true))
  await act(async () => { await Promise.resolve() })
  expect(measured).not.toHaveBeenCalled()
  expect(readHosts()).toEqual([
    { shown: 3, more: null },
    { shown: 1, more: '+2' },
  ])
})
