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
