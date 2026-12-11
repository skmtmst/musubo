// @vitest-environment happy-dom
/*
 * LAY-05(#982): Flex メッセージのプレビュー。
 *
 * 実際に DOM へ描画して「何が見えるか」を確かめる。
 *   - 直接の bubble / carousel はカードになる
 *   - {type:'flex', contents:{...}} のLINEメッセージ形も同じカードになる
 *   - 破損JSON・未対応type は生JSONだけの表示にせず、前景色つきの
 *     「プレビューできません」カードへ回す
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import FlexPreview from './flex-preview'

const BUBBLE = {
  type: 'bubble',
  body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: '予約のご案内' }] },
}

afterEach(cleanup)

describe('FlexPreview の描画結果', () => {
  it('直接の bubble はカードとして描画する', () => {
    const { container } = render(<FlexPreview content={JSON.stringify(BUBBLE)} />)
    expect(container.textContent).toContain('予約のご案内')
    expect(container.querySelector('[data-flex-preview="unavailable"]')).toBeNull()
  })

  it('carousel は中の bubble をすべて描画する', () => {
    const carousel = {
      type: 'carousel',
      contents: [
        BUBBLE,
        { type: 'bubble', body: { type: 'box', contents: [{ type: 'text', text: '2枚目のカード' }] } },
      ],
    }
    const { container } = render(<FlexPreview content={JSON.stringify(carousel)} />)
    expect(container.textContent).toContain('予約のご案内')
    expect(container.textContent).toContain('2枚目のカード')
  })

  it('flex メッセージ形（{type:flex, contents:{...}}）も同じカードになる', () => {
    const wrapped = { type: 'flex', altText: '予約のご案内です', contents: BUBBLE }
    const { container } = render(<FlexPreview content={JSON.stringify(wrapped)} />)
    expect(container.textContent).toContain('予約のご案内')
    expect(container.querySelector('[data-flex-preview="unavailable"]')).toBeNull()
  })

  it('flex で包まれた carousel も描画する', () => {
    const wrapped = {
      type: 'flex',
      altText: 'カード2枚',
      contents: { type: 'carousel', contents: [BUBBLE, BUBBLE] },
    }
    const { container } = render(<FlexPreview content={JSON.stringify(wrapped)} />)
    expect(container.textContent).toContain('予約のご案内')
  })

  it('未対応の形は「プレビューできません」と代替文を出す', () => {
    const unknown = { type: 'imagemap', baseUrl: 'https://example.com/x' }
    const { container } = render(<FlexPreview content={JSON.stringify(unknown)} />)
    const card = container.querySelector('[data-flex-preview="unavailable"]')
    expect(card).not.toBeNull()
    expect(card!.textContent).toContain('このメッセージはプレビューできません')
    // 白文字の継承で見えなくならないよう、前景色を自分で指定する。
    expect(card!.className).toContain('text-ink')
    // 生JSONは畳んだ詳細の中だけ。既定で生データだけの表示にしない。
    const pre = card!.querySelector('details pre')
    expect(pre).not.toBeNull()
    expect(card!.textContent).toContain('元のデータを表示')
  })

  it('LINEメッセージ形の altText を意味の手がかりとして出す', () => {
    const wrapped = { type: 'flex', altText: '新商品のお知らせ', contents: { type: 'unknown-container' } }
    const { container } = render(<FlexPreview content={JSON.stringify(wrapped)} />)
    const card = container.querySelector('[data-flex-preview="unavailable"]')
    expect(card!.textContent).toContain('新商品のお知らせ')
  })

  it('壊れたJSONでも空白・白文字にならず代替文を出す', () => {
    const { container } = render(<FlexPreview content='{"type":"bubble", 壊れている' />)
    const card = container.querySelector('[data-flex-preview="unavailable"]')
    expect(card).not.toBeNull()
    expect(card!.textContent).toContain('このメッセージはプレビューできません')
    expect(card!.className).toContain('text-ink')
  })
})

it('親の直接の子にFlex比率を付ける（WEB279）', () => {
  const bubble = { type: 'bubble', body: { type: 'box', contents: [{ type: 'box', layout: 'horizontal', contents: [{ type: 'text', text: '左', flex: 1 }, { type: 'text', text: '右', flex: 3 }] }] } }
  const { getByText } = render(<FlexPreview content={JSON.stringify(bubble)} />)
  expect((getByText('左').parentElement as HTMLElement).style.flexGrow).toBe('1')
  expect((getByText('右').parentElement as HTMLElement).style.flexGrow).toBe('3')
})
it('textのcontentsのspanを順番に描く（WEB280）', () => {
  const bubble = { type: 'bubble', body: { type: 'box', contents: [{ type: 'text', contents: [{ type: 'span', text: '通常' }, { type: 'span', text: '強調', weight: 'bold' }] }] } }
  const { getByText, container } = render(<FlexPreview content={JSON.stringify(bubble)} />)
  expect(container.textContent).toContain('通常強調')
  expect((getByText('強調') as HTMLElement).style.fontWeight).toBe('700')
})
it('flex:0の子は中身の幅で固定し縦に崩さない（E29）', () => {
  const bubble = { type: 'bubble', body: { type: 'box', contents: [{ type: 'box', layout: 'baseline', contents: [{ type: 'text', text: '期限', flex: 0 }, { type: 'text', text: '10月31日まで有効です' }] }] } }
  const { getByText } = render(<FlexPreview content={JSON.stringify(bubble)} />)
  const wrap = getByText('期限').parentElement as HTMLElement
  // `flex: 0`（= 0 1 0%）のままだと基準幅0%から最小内容幅まで縮み、1字ずつ縦に割れる。
  expect(wrap.style.flex).toBe('0 0 auto')
  expect(wrap.style.maxWidth).toBe('100%')
})

describe('Flex ボタンの高さと指定色', () => {
  const drawButtons = (contents: unknown[]) => render(<FlexPreview content={JSON.stringify({ type: 'bubble', footer: { type: 'box', layout: 'vertical', contents } })} />)
  const button = (label: string, props: Record<string, string> = {}) => ({ type: 'button', action: { type: 'message', label, text: label }, ...props })

  it('sm のボタンは md と既定より低く、文字は中央に置く', () => {
    const view = drawButtons([button('小', { height: 'sm' }), button('標準', { height: 'md' }), button('既定')])
    const small = view.getByText('小').style
    const medium = view.getByText('標準').style
    expect(Number.parseFloat(small.minHeight)).toBeLessThan(Number.parseFloat(medium.minHeight))
    expect(view.getByText('既定').style.minHeight).toBe(medium.minHeight)
    expect(small.alignItems).toBe('center')
  })

  it('色指定のない secondary と primary の既存の配色を保つ', () => {
    const view = drawButtons([button('薄い塗り', { style: 'secondary' }), button('主ボタン', { style: 'primary' }), button('指定なし')])
    expect(view.getByText('薄い塗り').style.backgroundColor).toBe('#f5f5f5')
    expect(view.getByText('主ボタン').style.color).toBe('#fff')
    expect(view.getByText('指定なし').style.backgroundColor).toBe('transparent')
  })

  it('secondary の色は背景へ、link の色は文字へ反映する', () => {
    const view = drawButtons([button('薄い青', { style: 'secondary', color: '#dbeafe' }), button('赤いリンク', { style: 'link', color: '#e11d48' })])
    expect(view.getByText('薄い青').style.backgroundColor).toBe('#dbeafe')
    expect(view.getByText('薄い青').style.color).toBe('#333')
    expect(view.getByText('赤いリンク').style.color).toBe('#e11d48')
    expect(view.getByText('赤いリンク').style.backgroundColor).toBe('transparent')
  })
})

describe('Flex の box spacing と子の margin', () => {
  const button = (text: string, margin?: string) => ({ type: 'button', action: { type: 'message', label: text, text }, ...(margin !== undefined ? { margin } : {}) })
  const pixels = (value: string) => Number.parseFloat(value) || 0
  const gapBefore = (element: HTMLElement, horizontal = false) => pixels(horizontal ? element.style.marginLeft : element.style.marginTop) + pixels(element.parentElement!.style.gap)

  it.each(['header', 'body', 'footer'])('%s の spacing を継承し、margin:none は上書きする', block => {
    const view = render(<FlexPreview content={JSON.stringify({ type: 'bubble', [block]: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [button('一番目'), button('二番目'), button('すき間なし', 'none')] } })} />)
    expect(gapBefore(view.getByText('一番目').parentElement!)).toBe(0)
    expect(gapBefore(view.getByText('二番目').parentElement!)).toBeGreaterThan(0)
    expect(gapBefore(view.getByText('すき間なし').parentElement!)).toBe(0)
  })

  it('入れ子の横 box は margin を横方向に適用し、spacing と足し算しない', () => {
    const view = render(<FlexPreview content={JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'box', layout: 'horizontal', spacing: 'md', contents: [button('先頭'), button('指定あり', 'sm'), button('指定なし')] }] } })} />)
    const explicit = view.getByText('指定あり').parentElement!
    const inherited = view.getByText('指定なし').parentElement!
    expect(gapBefore(explicit, true)).toBeGreaterThan(0)
    expect(gapBefore(explicit, true)).toBeLessThan(gapBefore(inherited, true))
    expect(pixels(explicit.style.marginTop)).toBe(0)
  })

  it('指定なしは間隔ゼロを保ち、先頭の明示 margin は反映する', () => {
    const view = render(<FlexPreview content={JSON.stringify({ type: 'bubble', footer: { type: 'box', layout: 'vertical', contents: [button('先頭の指定', 'sm'), button('間隔の指定なし')] } })} />)
    expect(gapBefore(view.getByText('先頭の指定').parentElement!)).toBeGreaterThan(0)
    expect(gapBefore(view.getByText('間隔の指定なし').parentElement!)).toBe(0)
  })
})

it('仕切り線の margin を二重に加算せず、ピクセル指定も反映する', () => {
  const view = render(<FlexPreview content={JSON.stringify({ type: 'bubble', footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [{ type: 'text', text: '前' }, { type: 'separator', margin: '12px' }] } })} />)
  const line = view.getByRole('separator')
  expect((Number.parseFloat(line.style.marginTop) || 0) + (Number.parseFloat(line.parentElement!.style.marginTop) || 0)).toBe(12)
})

it('描かれない子の後でも、表示上の先頭には spacing を付けない', () => {
  const view = render(<FlexPreview content={JSON.stringify({ type: 'bubble', footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [{}, { type: 'text', text: '表示上の先頭' }] } })} />)
  expect(Number.parseFloat(view.getByText('表示上の先頭').parentElement!.style.marginTop) || 0).toBe(0)
})
