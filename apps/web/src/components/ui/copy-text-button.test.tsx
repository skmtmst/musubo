// @vitest-environment happy-dom
/*
 * CopyTextButton（監査6 #665）を本物のReactで動かす試験。
 *
 * 見るのは3点:
 *   - 押すと表示文字列ではなく渡された全文がクリップボードへ入る
 *   - 成功するとボタンが「コピーしました」へ変わり、一定時間で元に戻る
 *   - clipboard API が失敗する環境では、全文を選んでコピーできる
 *     読み取り専用の欄と一言を出す（省略表示のままでは取り出せないため）
 */
import React, { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import CopyTextButton from './copy-text-button'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function stubClipboard(impl: (text: string) => Promise<void>) {
  const writeText = vi.fn(impl)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return writeText
}

afterEach(() => {
  cleanup()
})

describe.each(['text', 'primary', 'secondary', 'inline'] as const)('CopyTextButton (%s)', (variant) => {
  it('押すと全文をクリップボードへ書き、「コピーしました」へ変わる', async () => {
    const writeText = stubClipboard(async () => undefined)
    render(<CopyTextButton variant={variant === 'inline' ? 'text' : variant} size={variant === 'inline' ? 'inline' : undefined} value="{{var.open_hours}}" aria-label="営業時間の差し込みキーをコピー" />)

    const button = screen.getByRole('button', { name: '営業時間の差し込みキーをコピー' })
    await act(async () => { fireEvent.click(button) })

    expect(writeText).toHaveBeenCalledWith('{{var.open_hours}}')
    expect(button.textContent).toBe('コピーしました')
    expect(button.title).toBe('コピーしました')
  })

  it('「コピーしました」は一定時間で「コピー」へ戻る', async () => {
    vi.useFakeTimers()
    try {
      stubClipboard(async () => undefined)
      render(<CopyTextButton variant={variant === 'inline' ? 'text' : variant} size={variant === 'inline' ? 'inline' : undefined} value="abc" aria-label="値をコピー" />)

      const button = screen.getByRole('button', { name: '値をコピー' })
      await act(async () => { fireEvent.click(button) })
      expect(button.textContent).toBe('コピーしました')

      await act(async () => { vi.advanceTimersByTime(1600) })
      expect(button.textContent).toBe('コピー')
    } finally {
      vi.useRealTimers()
    }
  })

  it('コピーできない環境では全文を選べる欄と一言を出す', async () => {
    stubClipboard(async () => { throw new Error('denied') })
    render(<CopyTextButton variant={variant === 'inline' ? 'text' : variant} size={variant === 'inline' ? 'inline' : undefined} value="{{var.very_long_key_name}}" aria-label="キーをコピー" />)

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'キーをコピー' })) })

    const field = screen.getByLabelText('キーをコピー') as HTMLInputElement
    expect(field.value).toBe('{{var.very_long_key_name}}')
    expect(field.readOnly).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('コピーできませんでした')
  })
})

describe.each(['text', 'primary', 'secondary', 'inline'] as const)('権限ロック (%s)', variant => {
  it('理由を読み上げ、焦点・クリック・Enter・Spaceでコピーを実行しない', async () => {
    const writeText = stubClipboard(async () => undefined)
    const getValue = vi.fn(async () => 'secret')
    const onCopied = vi.fn()
    render(<CopyTextButton variant={variant === 'inline' ? 'text' : variant} size={variant === 'inline' ? 'inline' : undefined} getValue={getValue} onCopied={onCopied} lockedReason="運営の管理者だけができます。" disabled aria-label="記録をコピー" />)
    const button = screen.getByRole('button', { name: '記録をコピー' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('title')).toBeNull()
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('data-permission-locked')).toBe(true)
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('運営の管理者だけができます。')
    await act(async () => {
      button.focus()
      fireEvent.click(button)
      fireEvent.keyDown(button, { key: 'Enter' })
      fireEvent.keyDown(button, { key: ' ' })
    })
    expect(screen.getByRole('tooltip').textContent).toBe('運営の管理者だけができます。')
    expect(getValue).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
    expect(onCopied).not.toHaveBeenCalled()
  })
})

it('権限の理由を外すと同じボタンでコピーできる', async () => {
  const writeText = stubClipboard(async () => undefined)
  const { rerender } = render(<CopyTextButton value="record" lockedReason="管理者だけ" aria-label="記録をコピー" />)
  rerender(<CopyTextButton value="record" aria-label="記録をコピー" />)
  const button = screen.getByRole('button', { name: '記録をコピー' })
  expect(button.getAttribute('aria-disabled')).toBeNull()
  expect(button.hasAttribute('data-permission-locked')).toBe(false)
  await act(async () => fireEvent.click(button))
  expect(writeText).toHaveBeenCalledWith('record')
})
it.each(['text', 'primary', 'secondary', 'inline'] as const)('理由省略時のdisabledを保つ (%s)', async variant => {
  const writeText = stubClipboard(async () => undefined)
  render(<CopyTextButton variant={variant === 'inline' ? 'text' : variant} size={variant === 'inline' ? 'inline' : undefined} value="record" disabled aria-label="記録をコピー" />)
  const button = screen.getByRole('button', { name: '記録をコピー' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  expect(button.getAttribute('aria-disabled')).toBeNull()
  expect(button.hasAttribute('data-permission-locked')).toBe(false)
  await act(async () => fireEvent.click(button))
  expect(writeText).not.toHaveBeenCalled()
})

it('文字形式のロックでは色・カーソル・下線のutilitiesを外し、解除すると戻す', () => {
  const { rerender } = render(<CopyTextButton variant="text" value="record" lockedReason="管理者だけ" aria-label="記録をコピー" />)
  const button = screen.getByRole('button', { name: '記録をコピー' })
  for (const name of ['cursor-pointer', 'text-action', 'hover:underline', 'text-success']) {
    expect(button.classList.contains(name)).toBe(false)
  }
  rerender(<CopyTextButton variant="text" value="record" aria-label="記録をコピー" />)
  for (const name of ['cursor-pointer', 'text-action', 'hover:underline']) {
    expect(button.classList.contains(name)).toBe(true)
  }
  expect(button.getAttribute('title')).toBe('コピー')
})
it('コピー成功後にロックされても成功色のutilityとtitleを残さない', async () => {
  stubClipboard(async () => undefined)
  const { rerender } = render(<CopyTextButton value="record" aria-label="記録をコピー" />)
  const button = screen.getByRole('button', { name: '記録をコピー' })
  await act(async () => fireEvent.click(button))
  expect(button.classList.contains('text-success')).toBe(true)
  rerender(<CopyTextButton value="record" lockedReason="管理者だけ" aria-label="記録をコピー" />)
  expect(button.classList.contains('text-success')).toBe(false)
  expect(button.getAttribute('title')).toBeNull()
})
