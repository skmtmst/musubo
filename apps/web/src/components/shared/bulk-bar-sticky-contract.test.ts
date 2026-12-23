// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BulkBar from './bulk-bar'

const SRC = join(__dirname, '..', '..')
const CSS_FILES: Array<[string, string]> = [
  ['components/shared/bulk-bar.module.css', '.bar'],
  ['v8/scenarios/list.module.css', '.bulkRow'],
  ['v8/auto-replies/list.module.css', '.bulkRow'],
  ['app/reminders/list-v8.module.css', '.bulkRow'],
]

function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`)
  return start < 0 ? '' : css.slice(start, css.indexOf('}', start))
}

afterEach(cleanup)

describe('一括バーは長い一覧でも画面の下に付いてくる', () => {
  it.each(CSS_FILES)('%s の %s は position: sticky・bottom を持つ', (file, selector) => {
    const source = readFileSync(join(SRC, file), 'utf8')
    const body = block(source, selector)
    expect(body).toMatch(/position:\s*sticky/)
    expect(body).toMatch(/bottom:/)
  })

  it('共通BulkBarは選択件数と解除操作をバー領域として描画する', () => {
    const onClear = vi.fn()
    const { container } = render(
      React.createElement(BulkBar, { count: 3, onClear }, React.createElement('button', { type: 'button' }, '削除する')),
    )
    expect(container.textContent).toContain('3件を選択中')
    expect(container.textContent).toContain('削除する')
  })
})
