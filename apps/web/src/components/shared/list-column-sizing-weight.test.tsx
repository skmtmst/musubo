// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fitListColumns } from './list-column-sizing.mjs'

function rect(width: number, height = 24): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON() {
      return {}
    },
  } as DOMRect
}

afterEach(() => {
  cleanup()
  delete (document as Document & { __listColumnProbe?: unknown }).__listColumnProbe
  document.documentElement.querySelectorAll('[data-column-probe-host]').forEach((el) => el.remove())
  vi.restoreAllMocks()
})

function setupMeasurementMocks(tableWidth: number, intrinsicByCol: Record<string, number>) {
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
    const host = this.startContainer.nodeType === 3 ? this.startContainer.parentElement : (this.startContainer as HTMLElement)
    const key = host?.closest('[data-col-key]')?.getAttribute('data-col-key') ?? ''
    const width = intrinsicByCol[key] ?? Math.max(24, this.toString().trim().length * 10)
    return [rect(width, 20)] as unknown as DOMRectList
  })
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
    const host = this.startContainer.nodeType === 3 ? this.startContainer.parentElement : (this.startContainer as HTMLElement)
    const key = host?.closest('[data-col-key]')?.getAttribute('data-col-key') ?? ''
    const width = intrinsicByCol[key] ?? Math.max(24, this.toString().trim().length * 10)
    return rect(width, 20)
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-hidden-col')) return rect(0, 0)
    if (this.dataset.testid === 'frame' || this.tagName === 'TABLE' || this.tagName === 'TR') {
      return rect(tableWidth, 48)
    }
    const key = this.getAttribute('data-col-key') ?? this.closest('[data-col-key]')?.getAttribute('data-col-key') ?? ''
    if (key && intrinsicByCol[key] !== undefined) {
      return rect(intrinsicByCol[key], 24)
    }
    return rect(80, 24)
  })
}

it('subtracts row horizontal padding and column gaps (128px on 6 columns) before distributing weighted widths', () => {
  setupMeasurementMocks(1138, {
    rule: 293,
    status: 44,
    elapsed: 72,
    action: 86,
  })

  const { getByTestId } = render(
    <div
      data-testid="frame"
      data-column-layout=""
      data-column-sizing="content"
    >
      <table>
        <thead>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <th data-cell-grow="" data-cell-weight="1">いつ・だれに</th>
            <th data-col-key="rule">オートメーション</th>
            <th data-col-key="status">結果</th>
            <th data-cell-grow="" data-cell-weight="2">したこと</th>
            <th data-col-key="elapsed">かかった時間</th>
            <th data-col-key="action"><span className="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <tr data-testid="body-row" style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <td data-testid="col-0" data-cell-grow="" data-cell-weight="1"><span data-part="row-name">見本のお客さま</span></td>
            <td data-testid="col-1" data-col-key="rule"><span>初回購入フォロー</span></td>
            <td data-testid="col-2" data-col-key="status"><span data-design-node="xRvDB">完了</span></td>
            <td data-testid="col-3" data-cell-grow="" data-cell-weight="2"><span>テンプレート送信・タグ付与</span></td>
            <td data-testid="col-4" data-col-key="elapsed" data-list-number="">1.2 秒</td>
            <td data-testid="col-5" data-col-key="action"><button type="button" data-col-key="action">中身を見る</button></td>
          </tr>
        </tbody>
      </table>
    </div>,
  )

  fitListColumns(getByTestId('frame'))

  const widths = [0, 1, 2, 3, 4, 5].map((i) =>
    Number.parseInt(getByTestId(`col-${i}`).style.getPropertyValue('--list-content-column-width'), 10),
  )
  // Row chrome = 24 + 24 + 16 * 5 = 128px; fixed = 293 + 44 + 72 + 86 = 495px; remaining budget = 1138 - 128 - 495 = 515px.
  expect(widths[1]).toBe(293)
  expect(widths[2]).toBe(44)
  expect(widths[4]).toBe(72)
  expect(widths[5]).toBe(86)
  expect(widths[0] + widths[3]).toBe(515)
  expect(widths[0]).toBe(172)
  expect(widths[3]).toBe(343)
  expect(widths.reduce((sum, w) => sum + w, 0) + 128).toBe(1138)
})

it('subtracts row horizontal padding and column gaps (144px on 7 columns) before distributing weighted widths', () => {
  setupMeasurementMocks(1138, {
    trigger: 147,
    sent: 51,
    orders: 45,
    state: 76,
    action: 70,
  })

  const { getByTestId } = render(
    <div data-testid="frame" data-column-sizing="content">
      <table>
        <thead>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <th data-cell-grow="" data-cell-weight="2">配信</th>
            <th data-col-key="trigger">きっかけ</th>
            <th data-cell-grow="" data-cell-weight="3">対象</th>
            <th data-col-key="sent">今月 送信</th>
            <th data-col-key="orders">注文</th>
            <th data-col-key="state">状態</th>
            <th data-col-key="action"><span className="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <td data-testid="col-0" data-cell-grow="" data-cell-weight="2"><a href="#row" data-row-link="">定期お届け案内</a></td>
            <td data-testid="col-1" data-col-key="trigger"><span>発送予定の3日前</span></td>
            <td data-testid="col-2" data-cell-grow="" data-cell-weight="3"><span>定期便を継続中のお客さま</span></td>
            <td data-testid="col-3" data-col-key="sent" data-list-number="">128</td>
            <td data-testid="col-4" data-col-key="orders" data-list-number="">—</td>
            <td data-testid="col-5" data-col-key="state"><span data-design-node="xRvDB">有効</span></td>
            <td data-testid="col-6" data-col-key="action"><button type="button" data-col-key="action">…</button></td>
          </tr>
        </tbody>
      </table>
    </div>,
  )

  fitListColumns(getByTestId('frame'))

  const widths = [0, 1, 2, 3, 4, 5, 6].map((i) =>
    Number.parseInt(getByTestId(`col-${i}`).style.getPropertyValue('--list-content-column-width'), 10),
  )
  // Row chrome = 24 + 24 + 16 * 6 = 144px; fixed = 147 + 51 + 45 + 76 + 70 = 389px; remaining budget = 1138 - 144 - 389 = 605px.
  expect(widths[0]).toBe(242)
  expect(widths[2]).toBe(363)
  expect(widths.reduce((sum, w) => sum + w, 0) + 144).toBe(1138)
})

it('excludes collapsed 0-width columns from gap count and redistributes their weight among visible columns', () => {
  setupMeasurementMocks(850, {
    fixedCol: 110,
    action: 80,
  })

  const { getByTestId } = render(
    <div data-testid="frame" data-column-layout="" data-column-sizing="content">
      <table>
        <thead>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <th data-cell-grow="" data-cell-weight="1">名前</th>
            <th data-cell-grow="" data-cell-weight="2">内容</th>
            <th data-hidden-col="" data-cell-grow="" data-cell-weight="2" style={{ display: 'none' }}>補足</th>
            <th data-col-key="fixedCol">状態</th>
            <th data-col-key="action"><span className="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <td data-testid="col-0" data-cell-grow="" data-cell-weight="1"><span data-list-name="">項目A</span></td>
            <td data-testid="col-1" data-cell-grow="" data-cell-weight="2"><span>本文</span></td>
            <td data-testid="col-2" data-hidden-col="" data-cell-grow="" data-cell-weight="2" style={{ display: 'none' }}><span>非表示</span></td>
            <td data-testid="col-3" data-col-key="fixedCol"><span data-design-node="xRvDB">公開</span></td>
            <td data-testid="col-4" data-col-key="action"><button type="button" data-col-key="action">編集</button></td>
          </tr>
        </tbody>
      </table>
    </div>,
  )

  fitListColumns(getByTestId('frame'))

  // 4 visible columns => chrome = 48 + 16 * 3 = 96px; fixed = 110 + 80 = 190px; budget = 850 - 96 - 190 = 564px (split 1:2 => 188 + 376).
  expect(getByTestId('col-0').style.getPropertyValue('--list-content-column-width')).toBe('188px')
  expect(getByTestId('col-1').style.getPropertyValue('--list-content-column-width')).toBe('376px')
  expect(getByTestId('col-2').style.getPropertyValue('--list-content-column-width')).toBe('')
})

it('caps long non-fixed support columns in flexibleContent mode even when weighted columns are used', () => {
  setupMeasurementMocks(700, {
    head0: 60,
    head1: 60,
    head2: 60,
    longSupport: 520,
    action: 80,
  })

  const { getByTestId } = render(
    <div data-testid="frame" data-column-layout="" data-column-sizing="content">
      <table>
        <thead>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <th data-col-key="head0" data-cell-grow="" data-cell-weight="1">名前</th>
            <th data-col-key="head1">ルール説明</th>
            <th data-col-key="head2" data-cell-grow="" data-cell-weight="2">実行内容</th>
            <th data-col-key="action"><span className="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <td data-testid="col-0" data-col-key="head0" data-cell-grow="" data-cell-weight="1"><span data-list-name="">顧客A</span></td>
            <td data-testid="col-1" data-col-key="longSupport"><span>とても長い補助説明テキストで幅を取り過ぎる列の見本です</span></td>
            <td data-testid="col-2" data-col-key="head2" data-cell-grow="" data-cell-weight="2"><span>タグ付与</span></td>
            <td data-testid="col-3" data-col-key="action"><button type="button" data-col-key="action">開く</button></td>
          </tr>
        </tbody>
      </table>
    </div>,
  )

  fitListColumns(getByTestId('frame'))

  const w0 = Number.parseInt(getByTestId('col-0').style.getPropertyValue('--list-content-column-width'), 10)
  const w1 = Number.parseInt(getByTestId('col-1').style.getPropertyValue('--list-content-column-width'), 10)
  const w2 = Number.parseInt(getByTestId('col-2').style.getPropertyValue('--list-content-column-width'), 10)
  const w3 = Number.parseInt(getByTestId('col-3').style.getPropertyValue('--list-content-column-width'), 10)
  // Chrome = 48 + 16 * 3 = 96px; total available = 604px. Long support col (520px) must be capped so weighted cols keep >= 120px combined.
  expect(w1).toBeLessThan(520)
  expect(w0 + w2).toBeGreaterThanOrEqual(120)
  expect(w0 + w1 + w2 + w3 + 96).toBe(700)
})

it('keeps full table width minus fixed columns on native table rows without row padding or column gap', () => {
  setupMeasurementMocks(1000, {
    created: 110,
    status: 90,
    action: 50,
  })

  const { getByTestId } = render(
    <div data-testid="frame" data-column-sizing="content">
      <table>
        <colgroup>
          <col />
          <col />
          <col />
          <col />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th data-cell-grow="" data-cell-weight="2">名前</th>
            <th data-cell-grow="" data-cell-weight="1">できること</th>
            <th data-col-key="created">作った日</th>
            <th data-col-key="status">状態</th>
            <th data-col-key="action"><span className="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td data-testid="col-0" data-cell-grow="" data-cell-weight="2"><span data-list-name="">本番キー</span></td>
            <td data-testid="col-1" data-cell-grow="" data-cell-weight="1"><span>読み取り・送信</span></td>
            <td data-testid="col-2" data-col-key="created"><span data-list-date-time="">2026/12/01</span></td>
            <td data-testid="col-3" data-col-key="status"><span data-design-node="xRvDB">有効</span></td>
            <td data-testid="col-4" data-col-key="action"><button type="button" data-col-key="action">…</button></td>
          </tr>
        </tbody>
      </table>
    </div>,
  )

  fitListColumns(getByTestId('frame'))

  // Native tr: chrome = 0; fixed = 110 + 90 + 50 = 250; remaining = 750 split 2:1 => 500 and 250.
  expect(getByTestId('col-0').style.getPropertyValue('--list-content-column-width')).toBe('500px')
  expect(getByTestId('col-1').style.getPropertyValue('--list-content-column-width')).toBe('250px')
})

it('treats an unweighted grow column as weight 1 when paired with an explicitly weighted column', () => {
  setupMeasurementMocks(900, {
    status: 100,
    action: 72,
  })

  const { getByTestId } = render(
    <div data-testid="frame" data-column-layout="" data-column-sizing="content">
      <table>
        <thead>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <th data-cell-grow="">名前</th>
            <th data-cell-grow="" data-cell-weight="2">内容</th>
            <th data-col-key="status">状態</th>
            <th data-col-key="action"><span className="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <tr style={{ display: 'flex', paddingLeft: '24px', paddingRight: '24px', columnGap: '16px' }}>
            <td data-testid="col-0" data-cell-grow=""><span data-list-name="">見本A</span></td>
            <td data-testid="col-1" data-cell-grow="" data-cell-weight="2"><span>詳細テキスト</span></td>
            <td data-testid="col-2" data-col-key="status"><span data-design-node="xRvDB">有効</span></td>
            <td data-testid="col-3" data-col-key="action"><button type="button" data-col-key="action">開く</button></td>
          </tr>
        </tbody>
      </table>
    </div>,
  )

  fitListColumns(getByTestId('frame'))

  // 4 cols => chrome = 48 + 48 = 96; fixed = 100 + 72 = 172; budget = 900 - 96 - 172 = 632 (split 1:2 => 211 + 421).
  expect(getByTestId('col-0').style.getPropertyValue('--list-content-column-width')).toBe('211px')
  expect(getByTestId('col-1').style.getPropertyValue('--list-content-column-width')).toBe('421px')
})
