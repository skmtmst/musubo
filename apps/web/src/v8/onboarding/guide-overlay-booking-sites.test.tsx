// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GuideOverlay } from './guide-overlay'
import { BOOKING_SITES_ANCHOR, BOOKING_SITES_COMPLETE_SIGNAL, guideProcedureTotal } from './guide-script'

/* A06 グルメサイトと連携する（Card A06 v02 t7Wl9Q）の吹き出し。 */
function mountTarget() {
  const element = document.createElement('section')
  element.setAttribute('data-guide-anchor', BOOKING_SITES_ANCHOR)
  element.getBoundingClientRect = () => ({ left: 264, top: 288, width: 828, height: 202, right: 1092, bottom: 490, x: 264, y: 288, toJSON: () => ({}) }) as DOMRect
  document.body.appendChild(element)
}
const render2 = (procedureIndex: number) => {
  const onAdvanceProcedure = vi.fn()
  render(<GuideOverlay active stepKey="bookingSites" stepLabel="グルメサイトと連携する" stepOrder={7} procedureIndex={procedureIndex}
    segments={[true, true, true, true, true, true, false, false, true, false]} onAdvanceProcedure={onAdvanceProcedure} onPause={vi.fn()} />)
  return onAdvanceProcedure
}
afterEach(() => { cleanup(); document.body.innerHTML = '' })

it('手順は2つ。1は発行を待ち、主ボタンを出さない', () => {
  expect(guideProcedureTotal('bookingSites')).toBe(2)
  mountTarget()
  render2(1)
  expect(screen.getByText('手順 1/2')).toBeTruthy()
  expect(screen.getByText('取り込みアドレスを発行しましょう')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '完了して次へ' })).toBeNull()
})

it('手順2の［完了して次へ］は合図だけを出し、吹き出しは勝手に進めない', () => {
  mountTarget()
  const signals: string[] = []
  const listen = (event: Event) => signals.push((event as CustomEvent<{ anchor: string }>).detail.anchor)
  window.addEventListener('lh:v8:guide-signal', listen)
  const advance = render2(2)
  expect(screen.getByText('予約サイトの通知先に足す')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '完了して次へ' }))
  window.removeEventListener('lh:v8:guide-signal', listen)
  expect(signals).toEqual([BOOKING_SITES_COMPLETE_SIGNAL])
  expect(advance).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'この手順をスキップ' })).toBeTruthy()
})
