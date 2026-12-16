import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
// @ts-expect-error 点検の道具は素のJSで型定義を持たない。
import { loadCatalog, run, scanCodeFile } from './v8-pattern-audit.mjs'

function put(root: string, rel: string, text: string) {
  const file = join(root, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

it.each([
  ["import Query from '@/components/shared/search-field'", ''],
  ["import { SearchField as Query } from '@/components/shared/search-field'", ''],
  ["import { Query } from './barrel'", "export { default as Query } from '@/components/shared/search-field'"],
  ["import Query from './barrel'", "import Field from '@/components/shared/search-field'; export default Field"],
  ["import { Query } from './barrel'", "import Field from '@/components/shared/search-field'; export { Field as Query }"],
])('検索欄自身の別名束縛を検出する: %s', (head, barrel) => {
  const root = mkdtempSync(join(tmpdir(), 'pattern-search-alias-'))
  try {
    const file = 'apps/web/src/v8/probe/page.tsx'
    put(root, 'apps/web/src/components/shared/search-field.tsx', 'export default function SearchField(){return <div/>}; export { SearchField }')
    put(root, 'apps/web/src/v8/probe/barrel.ts', barrel)
    put(root, file, `${head}; export function P(){return <Query />}`)
    const catalog = loadCatalog()
    const pattern = catalog.patterns.find((p: { id: string }) => p.id === 'toolbar')!
    expect(scanCodeFile(pattern, file, readFileSync(join(root, file), 'utf8'), catalog._global, root).filter((h: { signal: string }) => h.signal === 'search-alone')).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('別名の検索欄でも正しい祖先だけを認め、スコープで隠れた名前には別名検出を適用しない', () => {
  const root = mkdtempSync(join(tmpdir(), 'pattern-alias-scope-'))
  try {
    const file = 'apps/web/src/v8/probe/page.tsx'
    put(root, 'apps/web/src/components/shared/search-field.tsx', 'export default function SearchField(){return <div/>}')
    put(root, 'apps/web/src/components/shared/inbox-list.tsx', 'export function InboxListSearch(){return <div/>}')
    const catalog = loadCatalog()
    const pattern = catalog.patterns.find((p: { id: string }) => p.id === 'toolbar')!
    const head = "import Query from '@/components/shared/search-field'; import { InboxListSearch as Slot } from '@/components/shared/inbox-list';"
    const scan = (body: string) => scanCodeFile(pattern, file, head + body, catalog._global, root).filter((h: { signal: string }) => h.signal === 'search-alone')
    expect(scan('export function P(){return <Slot><Query /></Slot>}')).toHaveLength(0)
    expect(scan('export function P(){return <Slot><div className="fixed"><Query /></div></Slot>}')).toHaveLength(1)
    expect(scan('export function P({ Query }: any){return <Query />}')).toHaveLength(0)
    expect(scan('export function P(){return <Slot><Query /></Slot>} export function Q(){return <Query />}')).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('検索欄以外の別名部品と見た目の上書きも検出する', () => {
  const root = mkdtempSync(join(tmpdir(), 'pattern-alias-other-'))
  try {
    const file = 'apps/web/src/v8/probe/page.tsx'
    put(root, 'apps/web/src/components/shared/probe.tsx', 'export function SortSelect(){return <div/>}; export function StatusPill(){return <div/>}')
    put(root, 'apps/web/src/components/shared/button.tsx', 'export default function Button(){return <button/>}')
    put(root, file, "import { SortSelect as Order, StatusPill as State } from '@/components/shared/probe'; import Action from '@/components/shared/button'; export function P(){return <><Order /><State /><Action style={{ color: 'red' }}>保存</Action></>}")
    const report = run({ code: root })
    expect(report.code.a.toolbar.filter((h: { signal: string }) => h.signal === 'sort-alone')).toHaveLength(1)
    expect(report.code.a['status-badge'].filter((h: { signal: string }) => h.signal === 'old-pill')).toHaveLength(1)
    expect(report.code.b['primary-button'].filter((h: { kind: string }) => h.kind === 'prop:style')).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
