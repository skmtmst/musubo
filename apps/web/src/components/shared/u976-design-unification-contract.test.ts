// @vitest-environment happy-dom
import React from 'react'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Button from './button'
import Dialog from './dialog'
import { RequiredBadge } from './form-controls'
import SearchField from './search-field'

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8')

afterEach(cleanup)

describe('デザイン統一の共通部品契約', () => {
  const globals = read('../../app/globals.css')
  const button = read('./button.module.css')
  const dialogCss = read('./dialog.module.css')
  const formControlsCss = read('./form-controls.module.css')
  const layout = read('../../app/layout.tsx')

  it('U080: 書体の正本は --font-sans で、antialiased や Noto 先行を付けない', () => {
    expect(globals).not.toMatch(/--font-sans:\s*var\(--font-noto-sans-jp\)/)
    expect(layout).not.toContain('fontFamily')
    expect(layout).not.toMatch(/className="[^"]*\bantialiased\b/)
    const sharedCss = readdirSync(__dirname).filter((name) => name.endsWith('.css')).map((name) => read(`./${name}`)).join('\n')
    expect(sharedCss).not.toMatch(/-webkit-font-smoothing:\s*antialiased/)
    expect(sharedCss).not.toMatch(/font-family:\s*var\(--font-noto-sans-jp\)/)
  })

  it('U077/U084: 危険操作は共通Buttonのdanger役割で描画され、CSSはdanger色＋白文字を持つ', () => {
    render(React.createElement(Button, { variant: 'danger' }, '削除する'))
    expect(screen.getByRole('button', { name: '削除する' }).className).toMatch(/danger/)
    expect(button).toMatch(/\.danger\s*{[^}]*background:\s*var\(--color-danger-action\)/s)
    expect(button).toMatch(/\.danger\s*{[^}]*color:\s*var\(--color-on-accent\)/s)
  })

  it('U083: Dialogの操作は共通Buttonを描画し、dialog CSSに自前ボタン定義を持たない', () => {
    render(React.createElement(Dialog, { open: true, title: '確認', onCancel: vi.fn(), onConfirm: vi.fn() }, '内容'))
    const buttons = screen.getAllByRole('button')
    expect(buttons.length).toBeGreaterThanOrEqual(2)
    expect(dialogCss).not.toMatch(/\.cancel\b|\.confirm\b/)
    expect(dialogCss).not.toMatch(/\.button\s*{/)
  })

  it('U086: 必須の印はRequiredBadgeで描画し、danger色トークンを使う', () => {
    const { container } = render(React.createElement(RequiredBadge))
    expect(container.textContent).toContain('必須')
    expect(formControlsCss).toMatch(/\.required\s*{[^}]*var\(--color-danger\)/s)
  })

  it('U087: 検索欄はaria-labelをaccessible nameとして描画する', () => {
    render(React.createElement(SearchField, { 'aria-label': '名前で検索', value: '', onChange: () => {} }))
    expect(screen.getByRole('searchbox', { name: '名前で検索' })).toBeTruthy()
  })
})
