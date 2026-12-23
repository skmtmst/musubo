// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import FolderColorButton from '@/components/shared/folder-color-button'

const COLORS = [
  { value: '#ef4444', name: '赤' },
  { value: '#3b82f6', name: '青' },
  { value: '#10b981', name: '緑' },
]

function Harness() {
  const [color, setColor] = useState<string | null>('#ef4444')
  return React.createElement(FolderColorButton, {
    value: color,
    onChange: setColor,
    colors: COLORS,
    appearance: 'palette',
  })
}

afterEach(cleanup)

describe('V8フォルダの色', () => {
  it('選択状態をラジオボタンとして伝え、矢印キーで色を切り替えられる', () => {
    render(React.createElement(Harness))
    const red = screen.getByRole('radio', { name: '赤' })
    const blue = screen.getByRole('radio', { name: '青' })
    const green = screen.getByRole('radio', { name: '緑' })

    expect(red.getAttribute('aria-checked')).toBe('true')
    expect(blue.getAttribute('aria-checked')).toBe('false')

    fireEvent.keyDown(red, { key: 'ArrowRight' })
    expect(red.getAttribute('aria-checked')).toBe('false')
    expect(blue.getAttribute('aria-checked')).toBe('true')

    fireEvent.keyDown(blue, { key: 'ArrowRight' })
    expect(green.getAttribute('aria-checked')).toBe('true')
  })
})
