// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import DateTimeField from './date-time-field'

const styles = readFileSync(join(__dirname, 'time-field-v8.module.css'), 'utf8')

afterEach(cleanup)

describe('日時選択の時・分欄の幅追従契約', () => {
  it('時刻の入力は素のselectを使わずTimeFieldV8を幅追従で描画する', () => {
    render(React.createElement(DateTimeField, { value: '2026-10-01T10:30', onChange: () => {}, 'aria-label': '配信日時' }))
    fireEvent.click(screen.getByRole('button', { name: /配信日時/ }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('select')).toBeNull()
    const timeField = dialog.querySelector('[data-choice-time][data-size="field"]')
    expect(timeField).not.toBeNull()
    expect(timeField?.querySelector('input[role="combobox"]')).not.toBeNull()
    expect(styles).toMatch(/\.root\s*\{[^}]*width:\s*100%/)
  })

  it('ラベル側は flex の最小幅を外して縮める（min-width: 0）', () => {
    expect(styles).toMatch(/\.root\s*\{[^}]*min-width:\s*0/)
  })
})
