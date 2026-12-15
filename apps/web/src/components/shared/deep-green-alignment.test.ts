// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { installSharedStyles } from './shared-style-test-support'
import { ListFilterChoices } from './list-toolbar'

const SRC = join(__dirname, '..', '..')

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function resolveColor(expr: string, parent: HTMLElement = document.body): string {
  const probe = document.createElement('span')
  probe.style.color = expr
  parent.append(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color
}

let removeSharedStyles: (() => void) | undefined
let filterStyle: HTMLStyleElement | undefined

beforeAll(async () => {
  removeSharedStyles = await installSharedStyles([])
  filterStyle = document.createElement('style')
  filterStyle.textContent = stripComments(readFileSync(join(__dirname, 'filter-chip.css'), 'utf8'))
  document.head.append(filterStyle)
})

afterEach(() => cleanup())
afterAll(() => {
  filterStyle?.remove()
  removeSharedStyles?.()
})

describe('管理画面の緑は深い緑にそろえ、明るい緑をLINE専用以外に残さない', () => {
  it('シナリオ配信結果の到達率バーは深い緑の変数を参照し、明るい緑や旧トークンを残さない', () => {
    const css = stripComments(readFileSync(join(SRC, 'app', 'globals.css'), 'utf8'))
    expect(css).not.toMatch(/--tpl-sc2-bar-fill:\s*#06c755/i)
    expect(css).not.toMatch(/--tpl-rs-line-green:\s*#06c755/i)

    const deep = resolveColor('var(--color-accent-deep)')
    expect(resolveColor('var(--tpl-sc2-bar-fill)')).toBe(deep)
    expect(resolveColor('var(--tpl-sc2-bar-fill)')).toBe(resolveColor('#087a3e'))

    try {
      document.documentElement.style.setProperty('--color-accent-deep', '#123456')
      expect(resolveColor('var(--tpl-sc2-bar-fill)')).toBe(resolveColor('#123456'))
    } finally {
      document.documentElement.style.removeProperty('--color-accent-deep')
    }
  })

  it('申込アカウント一覧が使う共通の絞り込み札は深い緑の選択色を参照し、明るい緑を残さない', () => {
    const css = stripComments(readFileSync(join(__dirname, 'filter-chip.css'), 'utf8'))
    expect(css).not.toMatch(/#06c755/i)
    const choices = () => React.createElement(ListFilterChoices, {
      'aria-label': '申込の状態で絞り込む', value: 'pending', onChange: () => {},
      options: [{ value: 'pending', label: '未対応' }, { value: 'approved', label: '承認済み' }],
    })
    const view = render(choices())
    const activeButton = view.getByRole('button', { name: '未対応', pressed: true })

    try {
      const deep = resolveColor('var(--color-accent-deep)')
      expect(resolveColor('var(--color-selection-border)')).toBe(deep)
      expect(getComputedStyle(activeButton).color).toBe(deep)

      document.documentElement.style.setProperty('--color-selection-border', '#123456')
      view.unmount()
      const probe = render(choices())
      expect(getComputedStyle(probe.getByRole('button', { name: '未対応', pressed: true })).color).toBe(resolveColor('#123456'))
    } finally {
      document.documentElement.style.removeProperty('--color-selection-border')
    }
  })
})
