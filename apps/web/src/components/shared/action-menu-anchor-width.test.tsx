// @vitest-environment happy-dom
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import ActionMenu from './action-menu'

/** 「よく使う絞り込み」のように、ボタンの真下に開く箱はボタンより狭くしない（12-07 オーナー）。 */

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

function Harness({ match }: { match: boolean }) {
  const ref = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button ref={ref} type="button" data-testid="open">よく使う絞り込み</button>
      <ActionMenu open onClose={() => {}} anchorRef={ref} matchAnchorWidth={match} ariaLabel="よく使う絞り込み"
        items={[{ id: 'a', label: '差し込みあり', onSelect: () => {} }]} />
    </>
  )
}

function renderWithButtonWidth(match: boolean, width: number) {
  const original = HTMLElement.prototype.getBoundingClientRect
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.getAttribute('data-testid') === 'open') return { width, height: 36, top: 0, left: 0, right: width, bottom: 36, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    return original.call(this)
  }
  try {
    act(() => root.render(<Harness match={match} />))
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original
  }
  return document.querySelector<HTMLElement>('[role="menu"]')!
}

describe('ActionMenu matchAnchorWidth', () => {
  it('開くボタンの幅を箱の最小幅にする', () => {
    expect(renderWithButtonWidth(true, 131.6).style.minWidth).toBe('132px')
  })
  it('指定しない箱は今までどおり中身の幅', () => {
    expect(renderWithButtonWidth(false, 131.6).style.minWidth).toBe('')
  })
})
