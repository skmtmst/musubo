import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/*
  浮く面（MenuPortal）の器は中でスクロールする箱で、浮きの影と角丸を持つ。器の角丸が中の面の角丸と違うと、
  中の面の影・角が器の箱に切られ、角に灰色の三角やすき間が残る。中の面（Tailwind の rounded-*・CSS Modules の
  border-radius）と器の radius が食い違う箇所が出たら、ここで落とす。器に class を渡す箇所（器が自分で見た目を持つ）と、
  中身を変数で渡す箇所は数えない。
*/
const webRoot = resolve(__dirname, '../../..')

const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const RADIUS_TOKENS: Record<string, string> = {
  '--radius-card': 'card', '--radius-panel': 'panel', '--radius-control': 'control', '--select-menu-item-radius': 'menu-item',
}

/** CSS Modules の class ごとの角丸の名前（後に書いた規則が勝つ）。角丸を書いていない class は載らない。 */
export function cssRadii(css: string): Record<string, string> {
  const rules = [...withoutComments(css).matchAll(/(?:^|[\s,}])(?::root\s+)?\.([\w-]+)\s*\{([^}]*)\}/g)]
  return Object.fromEntries(rules.flatMap(rule => {
    const radius = rule[2].match(/border-radius\s*:\s*var\((--[\w-]+)\)/)
    return radius ? [[rule[1], RADIUS_TOKENS[radius[1]] ?? radius[1]]] : []
  }))
}

/** Tailwind の rounded-* の角丸の名前。書いていなければ null。 */
export function tailwindRadius(classes: string): string | null {
  const hit = classes.match(/(?:^|\s)rounded-(card|panel|control)(?=\s|$)/)
  return hit ? hit[1] : null
}

/** <MenuPortal ...> の開きタグの終わり（{} の中の > は数えない）。 */
function openTagEnd(source: string, start: number): number {
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const c = source[i]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return i
  }
  return -1
}

/** すぐ中の面の開きタグ。中身が変数・式なら null。 */
export function firstChildTag(source: string, afterOpen: number): string | null {
  const rest = source.slice(afterOpen + 1)
  const lead = rest.match(/^\s*/)?.[0].length ?? 0
  if (rest[lead] !== '<') return null
  const end = openTagEnd(rest, lead)
  return end < 0 ? null : rest.slice(lead, end + 1)
}

export function radiusMismatches(file: string, source: string, readCss: (from: string, spec: string) => string | null): string[] {
  const modules: Record<string, string> = Object.fromEntries([...source.matchAll(/import\s+(\w+)\s+from\s+['"]([^'"]+\.module\.css)['"]/g)].map(m => [m[1], m[2]]))
  return [...source.matchAll(/<MenuPortal\b/g)].flatMap(match => {
    const end = openTagEnd(source, match.index!)
    const open = end < 0 ? '' : source.slice(match.index, end + 1)
    const tag = end < 0 || /\bclassName=/.test(open) ? null : firstChildTag(source, end)
    if (!tag) return []
    const portal = open.match(/\bradius="([\w-]+)"/)?.[1] ?? 'card'
    const line = source.slice(0, match.index).split('\n').length
    /* className="…" と、className={…} の中の文字列（三項の両方の枝を含む）を読む。 */
    const value = tag.match(/className=(?:"([^"]*)"|\{([^}]*)\})/)
    const strings = value ? (value[1] !== undefined ? [value[1]] : [...value[2].matchAll(/(["'`])([^"'`]*)\1/g)].map(m => m[2])) : []
    const fromModules = [...tag.matchAll(/\b(\w+)\.(\w+)\b/g)].flatMap(ref => {
      const css = modules[ref[1]] ? readCss(file, modules[ref[1]]) : null
      return css ? [cssRadii(css)[ref[2]] ?? null] : []
    })
    return [...strings.map(tailwindRadius), ...fromModules].flatMap(child => child && child !== portal ? [`${file}:${line} 器 ${portal}・中の面 ${child}`] : [])
  })
}

const readCss = (from: string, spec: string) => {
  const path = spec.startsWith('@/') ? resolve(webRoot, 'src', spec.slice(2)) : resolve(webRoot, dirname(from), spec)
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

describe('浮く面の器の角丸は中の面とそろえる', () => {
  it('MenuPortal の器の radius と、すぐ中の面の角丸が食い違わない', () => {
    const files = execFileSync('git', ['grep', '-l', '<MenuPortal', '--', 'src/*.tsx', ':!*.test.tsx'], { cwd: webRoot, encoding: 'utf8' }).split('\n').filter(Boolean)
    const offenders = files.flatMap(file => radiusMismatches(file, readFileSync(resolve(webRoot, file), 'utf8'), readCss))
    expect(offenders).toEqual([])
  })

  it('数え方：Tailwind・CSS Modules の角丸を読み、器の既定は card、class を渡す器・変数の中身・コメントは数えない', () => {
    const css = '.a { border-radius: var(--radius-card); }\n.b { border-radius: var(--radius-panel); /* border-radius: var(--radius-card); */ }\n:root .c { color: red; }'
    const read = () => css
    const src = (open: string, child: string) => `import s from './x.module.css'\nconst A = () => <MenuPortal open ${open} onClose={() => {}}>${child}</MenuPortal>`
    expect(radiusMismatches('x.tsx', src('', '<div className="rounded-control border">'), read)).toHaveLength(1)
    expect(radiusMismatches('x.tsx', src('radius="control"', '<div className="rounded-control border">'), read)).toEqual([])
    expect(radiusMismatches('x.tsx', src('', '\n  <div className={s.b}>'), read)).toHaveLength(1)
    expect(radiusMismatches('x.tsx', src('radius="panel"', '<div className={s.b}>'), read)).toEqual([])
    expect(radiusMismatches('x.tsx', src('', '<div className={s.a}>'), read)).toEqual([])
    expect(radiusMismatches('x.tsx', src('', '<div className={s.c}>'), read)).toEqual([])
    expect(radiusMismatches('x.tsx', src('className="own"', '<div className="rounded-control">'), read)).toEqual([])
    expect(radiusMismatches('x.tsx', src('', '{menu}'), read)).toEqual([])
    expect(radiusMismatches('x.tsx', src('radius="panel"', '<section className={wide ? "rounded-panel p-4" : "rounded-control"}>'), read)).toHaveLength(1)
  })
})
