// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import LinePreview from './line-preview'
import LiffPhoneFrame from './liff-phone-frame'
import { PhonePreviewSizingContext } from './phone-preview-scale'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
const rect = (top: number, width: number, height: number) => ({ top, bottom: top + height, width, height, left: 0, right: width, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
it('viewportと親の切れる位置の両方へ収め、ウィンドウの縮小後もメニューまで見える倍率に更新する', () => {
  vi.useFakeTimers()
  vi.stubGlobal('innerHeight', 720)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.linePreviewPart === 'device-frame') return rect(300, 330, 410)
    if (this.dataset.clip === 'true') return rect(150, 350, 500)
    return rect(280, 326, 410)
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.clip === 'true' ? 500 : 0 })
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = original(element, pseudo)
    if ((element as HTMLElement).dataset.linePreviewPart === 'device-frame') return new Proxy(style, { get: (target, key) => key === 'width' ? '330px' : key === 'height' ? '410px' : Reflect.get(target, key) })
    return style
  })
  const { container } = render(<div data-phone-preview-boundary data-clip="true" style={{ overflowY: 'hidden' }}><LinePreview><p>中身</p></LinePreview></div>)
  const scale = () => Number((container.querySelector('[data-phone-preview-scale]') as HTMLElement).style.zoom)
  expect(scale()).toBeCloseTo((650 - 300 - 12) / 410)
  vi.stubGlobal('innerHeight', 500)
  act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(40) })
  expect(scale()).toBeCloseTo((500 - 300 - 12) / 410)
})

it.each(['600px', 'none'])('中身に追従するoverflow親（上限%s）が何度測り直されても縮み続けない', maximum => {
  let notify = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { notify = callback } observe() {} unobserve() {} disconnect() {} })
  vi.useFakeTimers(); vi.stubGlobal('innerHeight', 720)
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const css = original(el, pseudo)
    if ((el as HTMLElement).dataset.linePreviewPart === 'device-frame') return new Proxy(css, { get: (target, key) => key === 'width' ? '330px' : key === 'height' ? '410px' : Reflect.get(target, key) })
    return css
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.auto === 'true' ? 420 : 0 })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.auto === 'true') {
      const zoom = Number(this.querySelector<HTMLElement>('[data-phone-preview-scale]')?.style.zoom || 1)
      return rect(100, 326, 410 * zoom + 8)
    }
    return rect(100, this.dataset.linePreviewPart === 'device-frame' ? 330 : 326, 410)
  })
  const { container } = render(<div data-auto="true" style={{ overflowY: 'auto', maxHeight: maximum }}><LinePreview><p>見本</p></LinePreview></div>)
  const zoom = () => Number(container.querySelector<HTMLElement>('[data-phone-preview-scale]')!.style.zoom)
  const initial = zoom()
  for (let i = 0; i < 40; i++) act(() => { notify(); vi.advanceTimersByTime(20) })
  expect(zoom()).toBeCloseTo(326 / 330)
  expect(zoom()).toBe(initial)
})

it('下端で小さくなった見本はスクロール後に戻り、下端へ送っても縮まず中身の更新でも揺れない', () => {
  vi.useFakeTimers(); vi.stubGlobal('innerHeight', 720)
  let top = 680
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const css = original(element, pseudo)
    if ((element as HTMLElement).dataset.linePreviewPart === 'device-frame') return new Proxy(css, { get: (target, key) => key === 'width' ? '330px' : key === 'height' ? '410px' : Reflect.get(target, key) })
    return css
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rect(top, this.dataset.linePreviewPart === 'device-frame' ? 330 : 326, 410) })
  const { container } = render(<aside><LinePreview><p>見本</p></LinePreview></aside>)
  const zoom = () => Number(container.querySelector<HTMLElement>('[data-phone-preview-scale]')!.style.zoom)
  expect(zoom()).toBe(.4)
  top = 100
  act(() => { document.dispatchEvent(new Event('scroll')); vi.advanceTimersByTime(40) })
  expect(zoom()).toBeCloseTo(326 / 330)
  top = 680
  act(() => { document.dispatchEvent(new Event('scroll')); vi.advanceTimersByTime(40) })
  expect(zoom()).toBeCloseTo(326 / 330)
  act(() => { container.querySelector('p')!.dispatchEvent(new Event('scroll', { bubbles: true })); vi.advanceTimersByTime(40) })
  expect(zoom()).toBeCloseTo(326 / 330)
})


it.each(['line', 'liff'])('%sの見本は幅を保って中身へ伸び、下の操作の高さで止まり、短い中身へ戻る', kind => {
  vi.useFakeTimers(); vi.stubGlobal('innerHeight', 900)
  let contentHeight = 540, reads = 0, notify = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(private callback: (entries: ResizeObserverEntry[]) => void) {} observe(el: Element) { if (el.hasAttribute('data-phone-preview-content')) notify = () => this.callback([]) } unobserve() {} disconnect() {} })
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const css = original(el, pseudo)
    if ((el as HTMLElement).dataset.linePreviewPart === 'device-frame') return new Proxy(css, { get: (target, key) => key === 'width' ? '330px' : key === 'height' ? '410px' : Reflect.get(target, key) })
    return css
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-footer') ? rect(700, 326, 60) : rect(100, this.dataset.linePreviewPart === 'device-frame' ? 330 : 326, this.dataset.below ? 60 : 410)
  })
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { if (this.hasAttribute('data-phone-preview-content')) { reads++; return Math.max(250, contentHeight) } return 0 })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-phone-preview-content') ? 250 : 0 })
  const preview = (text: string) => <div data-page-template="create"><aside style={{display:'flex', flexDirection:'column', gap:'12px', paddingBottom:'8px'}}><div>{kind === 'line' ? <LinePreview title={null}><p>{text}</p></LinePreview> : <LiffPhoneFrame><p>{text}</p></LiffPhoneFrame>}</div><button data-below>お客さまの画面を確かめる</button></aside><footer data-footer data-template-region="footer" style={{position:'static'}}>保存する</footer></div>
  const { container, rerender } = render(preview('長い中身'))
  const phone = () => container.querySelector<HTMLElement>('[data-line-preview-part="device-frame"]')!
  const widthScale = 326 / 330
  const zoom = () => Number(container.querySelector<HTMLElement>('[data-phone-preview-scale]')!.style.zoom)
  expect(zoom()).toBeCloseTo(widthScale)
  expect(parseFloat(phone().style.height)).toBe(700)
  const initialReads = reads
  act(() => { document.dispatchEvent(new Event('scroll')); vi.advanceTimersByTime(40) })
  expect(reads).toBe(initialReads) // 外側を送るだけなら下限への仮計測は繰り返さない。
  contentHeight = 1200
  act(() => { notify(); vi.advanceTimersByTime(40) })
  expect(parseFloat(phone().style.height)).toBeCloseTo((900 - 100 - 12 - 60 - 12 - 8) / widthScale, 0)
  expect(zoom()).toBeCloseTo(widthScale)
  const full = phone().style.height
  for (let i = 0; i < 20; i++) act(() => { notify(); vi.advanceTimersByTime(20) })
  expect(phone().style.height).toBe(full)
  const footer = container.querySelector<HTMLElement>('[data-footer]')!
  footer.style.position = 'fixed'
  act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(40) })
  expect(parseFloat(phone().style.height)).toBeCloseTo((700 - 100 - 12 - 80) / widthScale, 0)
  footer.style.position = 'static'
  act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(40) })
  expect(phone().style.height).toBe(full)
  contentHeight = 80
  rerender(preview('短い中身'))
  act(() => { notify(); vi.advanceTimersByTime(40) })
  expect(parseFloat(phone().style.height)).toBe(410)
  expect(zoom()).toBeCloseTo(widthScale)
})

it('本物の比率を選んだLIFFは幅に合わせ、窓の高さや内容量で端末の高さも倍率も変えない', () => {
  vi.useFakeTimers(); vi.stubGlobal('innerHeight', 720)
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const css = original(el, pseudo)
    if ((el as HTMLElement).dataset.linePreviewPart === 'device-frame') return new Proxy(css, { get: (target, key) => key === 'width' ? '330px' : key === 'height' ? '690px' : Reflect.get(target, key) })
    return css
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rect(200, this.dataset.linePreviewPart === 'device-frame' ? 330 : 300, 690) })
  const view = render(<aside><LiffPhoneFrame heightMode="standard"><p>短い見本</p></LiffPhoneFrame></aside>)
  const zoom = () => Number(view.container.querySelector<HTMLElement>('[data-phone-preview-scale]')!.style.zoom)
  const device = () => view.container.querySelector<HTMLElement>('[data-line-preview-part="device-frame"]')!
  expect(zoom()).toBeCloseTo(300 / 330)
  expect(device().style.height).toBe('')
  view.rerender(<aside><LiffPhoneFrame heightMode="standard"><p>{'長い内容'.repeat(300)}</p></LiffPhoneFrame></aside>)
  vi.stubGlobal('innerHeight', 400)
  act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(40) })
  expect(zoom()).toBeCloseTo(300 / 330)
  expect(device().style.height).toBe('')
})

it('並ぶカードの格子では画面下端に掛かる下の段も同じ幅基準の倍率にそろえ、内側の窓では高さ制限を保つ', () => {
  vi.useFakeTimers(); vi.stubGlobal('innerHeight', 900)
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const css = original(element, pseudo)
    if ((element as HTMLElement).dataset.linePreviewPart === 'device-frame') {
      return new Proxy(css, { get: (target, key) => key === 'width' ? '330px' : key === 'height' ? '410px' : Reflect.get(target, key) })
    }
    return css
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const rowTop = this.closest('[data-row="bottom"]') ? 796 : this.closest('[role="dialog"]') ? 680 : 353
    return rect(rowTop, this.dataset.linePreviewPart === 'device-frame' ? 330 : 232, 410)
  })
  const { container } = render(
    <><PhonePreviewSizingContext.Provider value="card"><div data-card-height="equal">
      <article data-row="top"><LiffPhoneFrame><p>予約フォーム</p></LiffPhoneFrame></article>
      <article data-row="top"><LinePreview title={null}><p>上の段</p></LinePreview></article>
      <article data-row="bottom"><LinePreview title={null}><p>下の段</p></LinePreview></article>
      <div role="dialog"><LinePreview title={null}><p>編集窓</p></LinePreview></div>
    </div></PhonePreviewSizingContext.Provider><div data-card-height="equal" data-row="bottom"><LinePreview title={null}><p>既定の見本</p></LinePreview></div></>,
  )
  const zooms = [...container.querySelectorAll<HTMLElement>('[data-phone-preview-scale]')].map(el => Number(el.style.zoom))
  expect(zooms.slice(0, 3)).toEqual([232 / 330, 232 / 330, 232 / 330].map(value => expect.closeTo(value, 5)))
  expect(zooms[3]).toBeCloseTo((900 - 680 - 12) / 410)
  expect(zooms[4]).toBeCloseTo(0.4) // 既定の見本は従来の最小倍率まで縮む。
})

it('窓の開閉の動きが終わると位置を測り直し、見本自身や色の移り変わりでは測り直さない', () => {
  vi.useFakeTimers(); vi.stubGlobal('innerHeight', 720)
  let top = 360, reads = 0
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const css = original(element, pseudo)
    if ((element as HTMLElement).dataset.linePreviewPart === 'device-frame') {
      return new Proxy(css, { get: (target, key) => key === 'width' ? '330px' : key === 'height' ? '410px' : Reflect.get(target, key) })
    }
    return css
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return rect(top, this.dataset.linePreviewPart === 'device-frame' ? 330 : 326, 410)
  })
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-phone-preview-content')) { reads++; return 520 }
    return 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-phone-preview-content') ? 250 : 0
  })
  const { container } = render(<div role="dialog"><button type="button">変更する</button><LinePreview title={null}><p>届き方</p></LinePreview></div>)
  const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
  const button = container.querySelector<HTMLElement>('button')!
  const scaleRoot = container.querySelector<HTMLElement>('[data-phone-preview-scale]')!
  const phone = container.querySelector<HTMLElement>('[data-line-preview-part="device-frame"]')!
  const zoom = () => Number(scaleRoot.style.zoom)
  expect(zoom()).toBeCloseTo((720 - 360 - 12) / 410)
  const initialReads = reads
  top = 120
  const dispatchTransition = (target: HTMLElement, propertyName: string) => {
    const event = Object.assign(new Event('transitionend', { bubbles: true }), { propertyName })
    target.dispatchEvent(event)
  }
  act(() => {
    dispatchTransition(phone, 'scrollbar-color')
    dispatchTransition(phone, 'height')
    phone.dispatchEvent(new Event('animationend', { bubbles: true }))
    dispatchTransition(button, 'scrollbar-color')
    dispatchTransition(button, 'background-color')
    vi.advanceTimersByTime(40)
  })
  expect(reads).toBe(initialReads)
  expect(zoom()).toBeCloseTo((720 - 360 - 12) / 410)
  act(() => {
    dispatchTransition(dialog, 'transform')
    vi.advanceTimersByTime(40)
  })
  expect(reads).toBeGreaterThan(initialReads)
  expect(zoom()).toBeCloseTo(326 / 330)
})
