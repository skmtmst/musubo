import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/*
 * V8 の画面（src/v8）の独立性を守る見張り試験。
 * 古い画面ファイルを持ち込まない・管理画面 と分けない・CSS に数字を直書きしない。
 */
const ROOT = __dirname
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : [p]
  })
const all = files(ROOT).filter((f) => !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'))
const code = all.filter((f) => /\.(tsx?|jsx?)$/.test(f))
const css = all.filter((f) => f.endsWith('.css'))

describe('V8 の画面（src/v8）の決まり', () => {
  it('古い画面ファイル（src/app）を import しない', () => {
    const bad = code.flatMap((f) =>
      [...readFileSync(f, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)]
        .map((m) => m[1])
        .filter((s) => s.startsWith('@/app/') || /(^|\/)\.\.\/(\.\.\/)*app\//.test(s))
        .filter((s) => {
          // 現役V8のCSSと、描画を持たない型/純関数は旧画面ではない。
          if (s.endsWith('.module.css')) return false
          const base = s.startsWith('@/') ? join(ROOT, '..', s.slice(2)) : resolve(dirname(f), s)
          const pure = [base, `${base}.ts`].find(p => p.endsWith('.ts') && existsSync(p))
          return !pure || /from\s+['"](?:react|next\/)|createElement\s*\(/.test(readFileSync(pure, 'utf8'))
        })
        .map((s) => `${relative(ROOT, f)} → ${s}`),
    )
    expect(bad).toEqual([])
  })

  it("画面の中に見た目の切り替えを持ち込まない", () => {
    const bad = code.filter((f) => /useAdminTheme|data-theme=|theme\s*===?\s*['"]v7['"]/.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))
    expect(bad).toEqual([])
  })

  it('CSS に数字を直書きしない（0 と 1px の線だけ可）', () => {
    const bad = css.flatMap((f) => {
      const body = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      return [...body.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)]
        .filter(([, prop, value]) => !prop.startsWith('--'))
        .filter(([, , value]) => /(^|[\s(,])(?!0px|1px)\d+(\.\d+)?(px|rem|em)\b|#[0-9a-fA-F]{3,8}\b/.test(value))
        .map(([line]) => `${relative(ROOT, f)}: ${line.trim()}`)
    })
    expect(bad).toEqual([])
  })

  /*
   * 表・一覧の値の無い欄は共通の EmptyCell（薄い灰の「—」）を使う。画面の中で字の色の箱に「—」を手で入れない。
   * 下の一覧は、欄の並び（省略・大きな数など）も同じ箱が持っていて、置き換えに判断が要る所。減らすだけで、足さない。
   */
  it('値の無い欄を手で書かず、共通の EmptyCell を使う', () => {
    const allowed: Record<string, number> = {
      'booking-payments/payments-side.tsx': 1, 'broadcasts/list.tsx': 1, 'dashboard/sections.tsx': 1,
      'hq-broadcasts/create.tsx': 1, 'hq-broadcasts/list.tsx': 1, 'hq-templates/detail.tsx': 1,
      'inflow-links/detail.tsx': 1, 'inflow-links/list.tsx': 1, 'nen-health/parts.tsx': 1,
      'style-dashboard/lesson-roster.tsx': 2, 'style-dashboard/parts.tsx': 1, 'tag-edit/search-edit.tsx': 1,
    }
    const over = code.flatMap((f) => {
      const count = [...readFileSync(f, 'utf8').matchAll(/<span className=\{[^}]*\}>(?:\{emptyValue\('unknown'\)\}|—)<\/span>/g)].length
      const name = relative(ROOT, f)
      return count > (allowed[name] ?? 0) ? [`${name}: ${count}`] : []
    })
    expect(over).toEqual([])
  })
})
