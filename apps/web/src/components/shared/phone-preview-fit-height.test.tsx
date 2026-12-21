// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PhonePreviewFitHeight } from './phone-preview-fit-height'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

describe('見本を右の列の高さへ収める', () => {
  it('残りの高さより大きい見本は、残りに収まる倍率へ縮め、入れ物の高さも詰める', () => {
    const natural = 690
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.firstElementChild?.getAttribute('data-testid') === 'phone' ? natural : 0 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.role === 'page') return rect(60, 756)
      if (this.dataset.templateRegion === 'preview') return rect(124, 692)
      if (this.firstElementChild?.firstElementChild?.getAttribute('data-testid') === 'phone') return rect(368, 0)
      return rect(0, 0)
    })
    render(
      <div data-role="page" style={{ overflowY: 'auto' }}>
        <aside data-template-region="preview" style={{ position: 'sticky', maxHeight: '754px', paddingBottom: '24px' }}>
          <PhonePreviewFitHeight><span data-testid="phone">見本</span></PhonePreviewFitHeight>
        </aside>
      </div>,
    )
    const body = screen.getByTestId('phone').parentElement as HTMLElement, box = body.parentElement as HTMLElement
    // 見える下端は ページの下端816（列の上限 124+754=878 より手前）。残り = 816 - 368 - 24 = 424。
    expect(box.style.height).toBe('424px')
    expect(body.style.transform).toBe(`scale(${Math.round(424 / 690 * 1000) / 1000})`)
  })
  it('残りに収まる見本は元の大きさのまま（大きくはしない）', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.firstElementChild?.getAttribute('data-testid') === 'phone' ? 300 : 0 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.role === 'page') return rect(60, 756)
      if (this.dataset.templateRegion === 'preview') return rect(124, 692)
      if (this.firstElementChild?.firstElementChild?.getAttribute('data-testid') === 'phone') return rect(368, 0)
      return rect(0, 0)
    })
    render(<div data-role="page" style={{ overflowY: 'auto' }}><aside data-template-region="preview" style={{ position: 'sticky', maxHeight: '754px' }}><PhonePreviewFitHeight><span data-testid="phone">見本</span></PhonePreviewFitHeight></aside></div>)
    const body = screen.getByTestId('phone').parentElement as HTMLElement
    expect(body.style.transform).toBe('scale(1)')
    expect((body.parentElement as HTMLElement).style.height).toBe('300px')
  })
  it('列が固定されていない幅（縦に積む時）は縮めない', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => 690)
    render(<div style={{ overflowY: 'auto' }}><aside data-template-region="preview" style={{ position: 'static', maxHeight: 'none' }}><PhonePreviewFitHeight><span data-testid="phone">見本</span></PhonePreviewFitHeight></aside></div>)
    const body = screen.getByTestId('phone').parentElement as HTMLElement
    expect(body.style.transform).toBe('')
    expect((body.parentElement as HTMLElement).style.height).toBe('')
  })
})
