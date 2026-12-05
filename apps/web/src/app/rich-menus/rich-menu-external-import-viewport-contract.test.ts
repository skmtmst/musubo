// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExternalImportWorkspace, type LineMenu } from '@/v8/rich-menus/external-import'

const directory = dirname(fileURLToPath(import.meta.url))
// 狭い幅のメディアクエリとCSS Grid列幅はhappy-domで計算できないためCSSを直接検査する。
const importCss = readFileSync(join(directory, '../../v8/rich-menus/external-import.module.css'), 'utf8')

const SAMPLE_MENU: LineMenu = {
  richMenuId: 'rm-1',
  name: '外部メニュー',
  chatBarText: 'メニュー',
  size: { width: 2500, height: 1686 },
  areasCount: 2,
  areas: [
    { bounds: { x: 0, y: 0, width: 1250, height: 1686 }, action: { type: 'uri', label: 'A', url: 'https://example.com', text: null, displayText: null, richMenuAliasId: null, supported: true, unsupportedReason: null } },
  ],
  isCurrentDefault: false,
  adminManaged: false,
  adminInfo: null,
}

afterEach(() => {
  cleanup()
})

describe('取り込み候補の狭い行', () => {
  it('対象メニュー行は狭い幅で補助列を畳み、CSSでも5列固定を避ける', () => {
    const { container } = render(React.createElement(ExternalImportWorkspace, {
      external: { currentDefault: null, lineMenus: [SAMPLE_MENU] },
      loading: false,
      error: null,
      onBack: vi.fn(),
      onReload: vi.fn(),
      onImport: vi.fn(),
    }))
    expect(container.querySelector('.hidden.sm\\:block')).not.toBeNull()
    expect(importCss).toContain('var(--tpl-rml-ext-thumb-w) minmax(0, 1fr) auto')
    expect(importCss).toMatch(/@media \(min-width: 640px\)\s*\{[^}]*\.menuRow[^}]*var\(--tpl-rml-ext-col-a\)/)
  })
})
