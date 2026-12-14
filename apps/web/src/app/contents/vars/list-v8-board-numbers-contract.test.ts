import { readUiSource } from '../../../../scripts/test-ui-source.mjs'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const css = readUiSource(join(SRC, 'v8/common-vars/list.module.css'), 'utf8')
const tokens = readFileSync(join(SRC, 'app/globals.css'), 'utf8')

describe('V8共通情報の現役の型と数値', () => {
  it('見出しと行は共通の高さ・行余白に従う', () => {
    expect(css).toContain('height: var(--tpl-cv-head-h)')
    expect(css).toContain('height: var(--tpl-cv-row-h)')
    expect(css).toContain('padding-block: var(--tpl-cv-row-pad-block)')
    expect(tokens).toContain('--tpl-cv-row-pad-block: 12px')
  })
  it('ページ送りの余白は10/20・件数は字の型に従う', () => {
    expect(css).toContain('padding: var(--tpl-cv-pager-pad)')
    expect(tokens).toContain('--tpl-cv-pager-pad: 10px 20px')
    expect(css).toMatch(/\.pagerCount \{[^}]*font-size: var\(--text-label\)/s)
  })
  it('探す欄の幅200を使う', () => {
    expect(css).toContain('--list-search-width: var(--tpl-cv-search-w)')
    expect(tokens).toContain('--tpl-cv-search-w: 200px')
  })
})
