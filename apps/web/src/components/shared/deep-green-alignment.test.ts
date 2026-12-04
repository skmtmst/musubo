// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installSharedStyles } from './shared-style-test-support'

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
let appsStyle: HTMLStyleElement | undefined

beforeAll(async () => {
  removeSharedStyles = await installSharedStyles([])
  appsStyle = document.createElement('style')
  appsStyle.textContent = stripComments(readFileSync(join(SRC, 'v8', 'ops', 'applications.module.css'), 'utf8'))
  document.head.append(appsStyle)
})

afterAll(() => {
  appsStyle?.remove()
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

  it('申込アカウント一覧の絞り込み枠は深い緑の変数を参照し、明るい緑を残さない', () => {
    const css = stripComments(readFileSync(join(SRC, 'v8', 'ops', 'applications.module.css'), 'utf8'))
    expect(css).not.toMatch(/#06c755/i)

    const panel = document.createElement('article')
    panel.className = 'panel'
    const filters = document.createElement('div')
    filters.className = 'filters'
    const activeButton = document.createElement('button')
    activeButton.type = 'button'
    activeButton.setAttribute('data-active', '')
    filters.append(activeButton)
    panel.append(filters)
    document.body.append(panel)

    try {
      const deep = resolveColor('var(--color-accent-deep)')
      expect(resolveColor('var(--ap-brand)', panel)).toBe(deep)
      expect(getComputedStyle(activeButton).borderColor).toBe(deep)

      document.documentElement.style.setProperty('--color-accent-deep', '#123456')
      const probeButton = document.createElement('button')
      probeButton.type = 'button'
      probeButton.setAttribute('data-active', '')
      filters.append(probeButton)
      expect(resolveColor('var(--ap-brand)', panel)).toBe(resolveColor('#123456'))
      expect(getComputedStyle(probeButton).borderColor).toBe(resolveColor('#123456'))
    } finally {
      document.documentElement.style.removeProperty('--color-accent-deep')
      panel.remove()
    }
  })
})
