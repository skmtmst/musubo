import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
// @ts-expect-error 点検の道具は素のJSで型定義を持たない。
import { loadCatalog, run, scanCodeFile, scanPropOverrides } from './v8-pattern-audit.mjs'

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, readFileSync: vi.fn(actual.readFileSync), statSync: vi.fn(actual.statSync) }
})
afterEach(() => {
  vi.mocked(readFileSync).mockImplementation(fs.readFileSync)
  vi.mocked(statSync).mockImplementation(fs.statSync)
})
function put(root: string, rel: string, text: string) {
  const file = join(root, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}
const page = 'apps/web/src/v8/probe/page.tsx'
const owner = 'apps/web/src/components/shared/search-field.tsx'
const head = "import Query from '@/components/shared/search-field';"

it('同じ部品の読み込みと解析を走査内で共有し、次の走査では更新を読む', () => {
  const root = mkdtempSync(join(tmpdir(), 'component-memo-'))
  try {
    const file = put(root, owner, 'export default function SearchField(){return <div/>}; export { SearchField }')
    put(root, page, head + 'export function P(){return <><Query/><Query/><Query/></>}')
    put(root, page.replace('page', 'second'), "import { SearchField as Find } from '@/components/shared/search-field'; export function P(){return <Find/>}")
    const first = run({ code: root, only: ['toolbar'] })
    expect(first.code.a.toolbar.filter((h: { signal: string }) => h.signal === 'search-alone')).toHaveLength(4)
    // 既存の消費者・本体・登録照合の6回に、名前解決の1回だけを足す。
    expect(vi.mocked(readFileSync).mock.calls.filter(([path]) => String(path) === file)).toHaveLength(7)
    writeFileSync(file, 'export default function Other(){return <div/>}; export { Other as SearchField }')
    // 公開元・公開名が同じなら内部名の変更で検索欄を見失わない。
    expect(run({ code: root, only: ['toolbar'] }).code.a.toolbar).toHaveLength(4)
    writeFileSync(file, 'export function Other(){return <div/>}')
    expect(run({ code: root, only: ['toolbar'] }).code.a.toolbar).toHaveLength(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

function searchHits(root: string, file: string, source: string) {
  const catalog = loadCatalog()
  const pattern = catalog.patterns.find((p: { id: string }) => p.id === 'toolbar')!
  return scanCodeFile(pattern, file, source, catalog._global, root).filter((hit: { signal: string }) => hit.signal === 'search-alone')
}

it('別名のJSX探索はtsxだけに行う', () => {
  const root = mkdtempSync(join(tmpdir(), 'component-ts-only-'))
  try {
    put(root, owner, 'export default function SearchField(){return <div/>}')
    expect(searchHits(root, page.replace('.tsx', '.ts'), head + 'const view = <Query/>')).toHaveLength(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each(['read', 'stat'])('読めない読み込み先を検出の根拠にせず、走査を止めない: %s', operation => {
  const root = mkdtempSync(join(tmpdir(), 'component-unreadable-'))
  try {
    const target = put(root, owner, 'export default function SearchField(){return <div/>}')
    const denied = () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }) }
    if (operation === 'read') vi.mocked(readFileSync).mockImplementation((file, options) => {
      if (String(file) === target) denied()
      return fs.readFileSync(file, options)
    })
    else vi.mocked(statSync).mockImplementationOnce(denied)
    expect(searchHits(root, page, head + 'const view = <Query/>')).toHaveLength(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('JSX内の文字列で部品名に当たっても見た目の上書き位置を保つ', () => {
  const pattern = loadCatalog().patterns.find((p: { id: string }) => p.id === 'primary-button')!
  const content = '<VeryLongContainer>{`<Button className="bg-red-500" />`}</VeryLongContainer>'
  expect(scanPropOverrides(pattern, page, content)).toHaveLength(1)
})

it.each(['  ', '\n  '])('タグ名の前に空白があっても別名の検索欄を拾う: %j', space => {
  const root = mkdtempSync(join(tmpdir(), 'component-tag-start-'))
  try {
    put(root, owner, 'export default function SearchField(){return <div/>}')
    const catalog = loadCatalog()
    const pattern = catalog.patterns.find((p: { id: string }) => p.id === 'toolbar')!
    expect(scanCodeFile(pattern, page, head + `const view = <${space}Query/>`, catalog._global, root)).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each([
  ["export * from './b'", "export * from './a'", null],
  ["export { Query } from './b'", "export { Query } from './a'", null],
  ["import Query from './a'; export default Query", '', null],
  ["export * from './b'; export { default as Query } from '@/components/shared/search-field'", "export * from './a'", 'SearchField'],
])('循環の再公開で停止し、別経路の正しい宣言は残す: %s', (a, b, expected) => {
  const root = mkdtempSync(join(tmpdir(), 'component-cycle-'))
  try {
    put(root, owner, 'export default function SearchField(){return <div/>}')
    put(root, 'apps/web/src/v8/probe/a.ts', a!)
    put(root, 'apps/web/src/v8/probe/b.ts', b!)
    const source = a!.includes('export default') ? "import Query from './a'; const view = <Query/>" : "import { Query } from './b'; const view = <Query/>"
    expect(searchHits(root, page, source)).toHaveLength(expected === 'SearchField' ? 1 : 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each([
  ['中1 namespace default', "import * as SF from '@/components/shared/search-field'; const view = <SF.default/>"],
  ['中1 namespace named', "import * as SF from '@/components/shared/search-field'; const view = <SF.SearchField/>"],
  ['中1 namespace export', "import { SF } from './barrel'; const view = <SF.default/>", "export * as SF from '@/components/shared/search-field'"],
  ['中1 nested namespace', "import * as Box from './barrel'; const view = <Box.SF.default/>", "export * as SF from '@/components/shared/search-field'"],
  ['中1 local namespace reexport', "import { SF } from './barrel'; const view = <SF.default/>", "import * as Fields from '@/components/shared/search-field'; export { Fields as SF }"],
  ['中2 exported const', "import { Find } from './barrel'; const view = <Find/>", "import Original from '@/components/shared/search-field'; export const Find = Original"],
  ['中2 const default', "import Query from './barrel'; const view = <Query/>", "import Original from '@/components/shared/search-field'; const Alias = Original; export default Alias"],
  ['中2 chained const', "import { Find } from './barrel'; const view = <Find/>", "import Original from '@/components/shared/search-field'; const A = Original; const B = A; export { B as Find }"],
  ['中2 screen const', "import Query from '@/components/shared/search-field'; const LocalQuery = Query; const view = <LocalQuery/>"],
  ['中2 screen chain', "import Query from '@/components/shared/search-field'; function P(){ const A = Query; const LocalQuery = A; return <LocalQuery/> }"],
  ['低2 @ js', "import Query from '@/components/shared/search-field.js'; const view = <Query/>"],
  ['低2 @ js reexport', "import Query from './barrel'; const view = <Query/>", "export { default } from '@/components/shared/search-field.js'"],
] as const)('レビュー対照：%sを段の外で検出する', (_label: string, source: string, barrel?: string) => {
  const root = mkdtempSync(join(tmpdir(), 'component-review-positive-'))
  try {
    put(root, owner, 'function SearchField(){return <input/>}; export default SearchField; export { SearchField }')
    put(root, 'apps/web/src/v8/probe/barrel.ts', barrel ?? '')
    expect(searchHits(root, page, source)).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each([
  'export default function SearchField(){return <input/>}',
  'export default class SearchField {}',
])('レビュー対照：低1 default宣言の内部名をnamed exportと認めない %s', source => {
  const root = mkdtempSync(join(tmpdir(), 'component-default-not-named-'))
  try {
    put(root, owner, source)
    expect(searchHits(root, page, "import { SearchField as Query } from '@/components/shared/search-field'; const view = <Query/>")).toHaveLength(0)
    expect(searchHits(root, page, "import * as SF from '@/components/shared/search-field'; const view = <SF.SearchField/>")).toHaveLength(0)
    expect(searchHits(root, page, "import * as SF from '@/components/shared/search-field'; const view = <SF.default/>")).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each([
  "import * as SF from '@/components/shared/search-field'; function P(SF:any){ return <SF.default/> }",
  "import type * as SF from '@/components/shared/search-field'; const view = <SF.default/>",
  "import Query from '@/components/shared/search-field'; let LocalQuery = Query; const view = <LocalQuery/>",
  "import Query from '@/components/shared/search-field'; const LocalQuery = () => Query; const view = <LocalQuery/>",
  "import Query from '@/components/shared/search-field'; const LocalQuery = Query; function P(LocalQuery:any){ return <LocalQuery/> }",
  "const A = B; const B = A; const view = <A/>",
])('レビューの除外対照：横取り・型・let・関数ラップ・循環は追わない %s', source => {
  const root = mkdtempSync(join(tmpdir(), 'component-review-negative-'))
  try {
    put(root, owner, 'export default function SearchField(){return <input/>}')
    expect(searchHits(root, page, source)).toHaveLength(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each([
  "import Original from '@/components/shared/search-field'; export let Find = Original",
  "import Original from '@/components/shared/search-field'; export const Find = () => Original",
  "const A = B; const B = A; export { A as Find }",
])('レビューの再公開除外：let・関数ラップ・循環は検索欄としない %s', barrel => {
  const root = mkdtempSync(join(tmpdir(), 'component-module-alias-negative-'))
  try {
    put(root, owner, 'export default function SearchField(){return <input/>}')
    put(root, 'apps/web/src/v8/probe/barrel.ts', barrel)
    expect(searchHits(root, page, "import { Find } from './barrel'; const view = <Find/>")).toHaveLength(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('最終レビュー低1：検索枠の存在しないメンバーを正しい親として免除しない', () => {
  const root = mkdtempSync(join(tmpdir(), 'component-fake-search-member-'))
  try {
    put(root, owner, 'export default function SearchField(){return <input/>}')
    put(root, 'apps/web/src/components/shared/inbox-list.tsx', 'export function InboxListSearch(){return <div/>}')
    const imports = "import Query from '@/components/shared/search-field'; import { InboxListSearch } from '@/components/shared/inbox-list';"
    const proper = imports + 'const view = <InboxListSearch><Query/></InboxListSearch>'
    expect(searchHits(root, page, proper)).toHaveLength(0)
    expect(searchHits(root, page, imports + 'const view = <InboxListSearch.FakeSub><Query/></InboxListSearch.FakeSub>')).toHaveLength(1)
    expect(searchHits(root, page, proper)).toHaveLength(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('最終レビュー低2：constで再公開した名前空間の状態札の上書きを検出する', () => {
  const root = mkdtempSync(join(tmpdir(), 'component-const-namespace-badge-'))
  try {
    put(root, 'apps/web/src/components/shared/status-badge.tsx', 'export function StatusBadge(){return <span/>}')
    put(root, 'apps/web/src/v8/probe/barrel.ts', "import * as SB from '@/components/shared/status-badge'; export const Box = SB")
    const pattern = loadCatalog().patterns.find((p: { id: string }) => p.id === 'status-badge')!
    const scan = (source: string) => scanPropOverrides(pattern, page, source, root).filter((h: { kind: string }) => h.kind === 'prop:className')
    const proper = "import { Box } from './barrel'; const view = <Box.StatusBadge/>"
    expect(scan(proper)).toHaveLength(0)
    expect(scan(proper.replace('<Box.StatusBadge/>', '<Box.StatusBadge className="bg-red-500"/>'))).toHaveLength(1)
    expect(scan(proper)).toHaveLength(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
