/*
 * 浮き窓（MenuPortal）を描くファイルが、自分で document／window の押下・Escape を見て閉じる処理を増やさない見張り。
 * 浮き窓の外側の押下と Escape は共通部品がいちばん上の1枚ずつ閉じる。画面が別に閉じると、
 * 上に子の浮き窓がある時に親と子が一緒に閉じる。
 * 下の表は今ある数。減らすのはよいが、増やす・表に無いファイルで足すと落ちる。
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../', import.meta.url))
const KNOWN: Record<string, number> = {
  'components/hq/account-menu.tsx': 1,
  'components/shared/account-switch-menu.tsx': 1,
  'components/shared/action-menu.tsx': 2,
  'components/shared/bell-popover.tsx': 1,
  'components/shared/date-field.tsx': 2,
  'components/shared/folder-color-button.tsx': 1,
  'components/shared/notification-panel.tsx': 2,
}
const LISTENER = /\b(?:document|window)\s*\.\s*addEventListener\s*\(\s*['"`](?:pointerdown|mousedown|click|keydown)['"`]/g
/* コメントの中の書き方は数えない（文字列の中の // は残す）。 */
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\/|(^|[^:'"`\\])\/\/[^\n]*/g, (_match, lead: string | undefined) => lead ?? '')

function portalFiles(): string[] {
  const out = execFileSync('git', ['grep', '-l', '<MenuPortal', '--', '*.tsx'], { cwd: root, encoding: 'utf8' })
  return out.split('\n').filter(Boolean).filter((file) => !/\.test\.tsx$/.test(file) && file !== 'components/shared/menu-portal.tsx')
}

describe('浮き窓を描くファイルの自前の閉じる処理', () => {
  it('表に無いファイルでは持たず、表のファイルでは今の数より増やさない', () => {
    const files = portalFiles()
    expect(files.length).toBeGreaterThan(10)
    const over = files.flatMap((file) => {
      const count = (withoutComments(readFileSync(`${root}${file}`, 'utf8')).match(LISTENER) ?? []).length
      return count > (KNOWN[file] ?? 0) ? [`${file}: ${count}`] : []
    })
    expect(over).toEqual([])
  })
})

describe('数え方', () => {
  const count = (source: string) => (withoutComments(source).match(LISTENER) ?? []).length
  it('コメントの中は数えず、空白をはさんだ書き方は数える', () => {
    expect(count("// document.addEventListener('pointerdown', close)\n/* window.addEventListener('keydown', f) */\n{/* document.addEventListener('click', f) */}")).toBe(0)
    expect(count("document . addEventListener ( 'pointerdown', close)\nwindow.addEventListener(\n  `keydown`, f)")).toBe(2)
    expect(count("const url = 'https://example.test'; document.addEventListener('mousedown', f) // 閉じる")).toBe(1)
  })
})
