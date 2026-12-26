// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TouchChoiceButton from './touch-choice-button'

afterEach(cleanup)

describe('TouchChoiceButton', () => {
  it('選択状態を aria-pressed で伝え、クリックでハンドラを呼ぶ', () => {
    const onSelect = vi.fn()
    const { rerender } = render(
      <TouchChoiceButton selected={false} onClick={onSelect}>
        19:30
      </TouchChoiceButton>,
    )
    const btn = screen.getByRole('button', { name: '19:30' })
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(btn)
    expect(onSelect).toHaveBeenCalledTimes(1)

    rerender(
      <TouchChoiceButton selected onClick={onSelect}>
        19:30
      </TouchChoiceButton>,
    )
    expect(screen.getByRole('button', { name: '19:30' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('selected を渡さない単発操作では aria-pressed を付けない', () => {
    const onStep = vi.fn()
    render(
      <TouchChoiceButton aria-label="人数を1名増やす" onClick={onStep}>
        +
      </TouchChoiceButton>,
    )
    const btn = screen.getByRole('button', { name: '人数を1名増やす' })
    expect(btn.hasAttribute('aria-pressed')).toBe(false)
    fireEvent.click(btn)
    expect(onStep).toHaveBeenCalledTimes(1)
  })

  it('押せない理由があるときは焦点を残したまま操作を止め、焦点とタップで理由の吹き出しを出す', () => {
    const onSelect = vi.fn()
    render(
      <TouchChoiceButton
        selected={false}
        disabledReason="この時間帯は満席のため選べません"
        onClick={onSelect}
      >
        20:00 満席
      </TouchChoiceButton>,
    )
    const btn = screen.getByRole('button', { name: '20:00 満席' }) as HTMLButtonElement
    expect(btn.disabled).toBe(false)
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    const descId = btn.getAttribute('aria-describedby')
    expect(descId).toBeTruthy()
    expect(document.getElementById(descId!)?.textContent).toBe('この時間帯は満席のため選べません')

    act(() => {
      fireEvent.focus(btn)
    })
    expect(screen.getByRole('tooltip').textContent).toBe('この時間帯は満席のため選べません')

    fireEvent.click(btn)
    fireEvent.keyDown(btn, { key: 'Enter' })
    fireEvent.keyDown(btn, { key: ' ' })
    expect(onSelect).not.toHaveBeenCalled()

    act(() => {
      fireEvent.blur(btn)
    })
    act(() => {
      fireEvent.pointerDown(btn, { pointerType: 'touch' })
    })
    expect(screen.getByRole('tooltip').textContent).toBe('この時間帯は満席のため選べません')
  })

  it('候補カード形（variant="card"）と均等幅（grow）を描画できる', () => {
    const onPick = vi.fn()
    render(
      <TouchChoiceButton variant="card" grow selected onClick={onPick}>
        <span>見本 木村 さま</span>
      </TouchChoiceButton>,
    )
    const btn = screen.getByRole('button', { name: '見本 木村 さま' })
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(btn)
    expect(onPick).toHaveBeenCalledTimes(1)
  })
})
