import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
// @ts-expect-error 点検の道具は素のJSで型定義を持たない。
import { run } from './v8-pattern-audit.mjs'

function put(root: string, rel: string, text: string) {
  const file = join(root, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

it('受信箱の登録済み検索枠は通し、偽の枠・上書き・名前の横取り・隣の検索欄は拒む', () => {
  const root = mkdtempSync(join(tmpdir(), 'pattern-inbox-search-'))
  try {
    const file = 'apps/web/src/v8/demo/inbox.tsx'
    put(root, 'apps/web/src/components/shared/inbox-list.tsx', 'export function InboxListSearch() { return <div /> }')
    put(root, 'apps/web/src/components/shared/search-field.tsx', 'export default function SearchField() { return <div /> }')
    const proper = "import { InboxListSearch } from '@/components/shared/inbox-list'\nimport SearchField from '@/components/shared/search-field'\nexport function Inbox() { return <InboxListSearch><SearchField aria-label=\"検索\" value=\"\" onChange={() => {}} /></InboxListSearch> }"
    const audit = () => run({ code: root, only: ['toolbar'] }).code.a.toolbar.filter((hit: { signal: string }) => hit.signal === 'search-alone')
    put(root, file, proper)
    expect(audit()).toEqual([])
    put(root, file, proper.replace("@/components/shared/inbox-list", './fake'))
    expect(audit()).toHaveLength(1)
    put(root, file, proper.replace('Inbox()', 'Inbox({ InboxListSearch })'))
    expect(audit()).toHaveLength(1)
    put(root, file, "import SearchField from '@/components/shared/search-field'\nconst InboxListSearch = 'div'\nexport function Inbox() { return <InboxListSearch><SearchField aria-label=\"検索\" value=\"\" onChange={() => {}} /></InboxListSearch> }")
    expect(audit()).toHaveLength(1)
    put(root, file, proper.replace('<InboxListSearch>', '<InboxListSearch className="own">'))
    expect(audit()).toHaveLength(1)
    put(root, file, proper.replace('<SearchField', '<SearchField className="own"'))
    expect(audit()).toHaveLength(1)
    put(root, file, proper.replace('</InboxListSearch>', '</InboxListSearch><SearchField aria-label="隣" value="" onChange={() => {}} />').replace('<InboxListSearch>', '<><InboxListSearch>').replace(' /> }', ' /></> }'))
    expect(audit()).toHaveLength(1)
    put(root, file, proper)
    expect(audit()).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('受信箱の検索枠と検索欄の途中に見た目や配置の上書きがあれば免除しない', () => {
  const root = mkdtempSync(join(tmpdir(), 'pattern-inbox-search-path-'))
  try {
    const file = 'apps/web/src/v8/demo/inbox-path.tsx'
    put(root, 'apps/web/src/components/shared/inbox-list.tsx', 'export function InboxListSearch() { return <div /> }')
    put(root, 'apps/web/src/components/shared/search-field.tsx', 'export default function SearchField() { return <div /> }')
    const head = "import { InboxListSearch } from '@/components/shared/inbox-list'\nimport SearchField from '@/components/shared/search-field'\n"
    const audit = () => run({ code: root, only: ['toolbar'] }).code.a.toolbar.filter((hit: { signal: string }) => hit.signal === 'search-alone')

    put(root, file, `${head}export function Inbox() { return <InboxListSearch><div style={{ position: 'fixed' }}><SearchField aria-label="検索" value="" onChange={() => {}} /></div></InboxListSearch> }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox() { return <InboxListSearch><div className="fixed"><SearchField aria-label="検索" value="" onChange={() => {}} /></div></InboxListSearch> }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox(extra: Record<string, unknown>) { return <InboxListSearch><div {...extra}><SearchField aria-label="検索" value="" onChange={() => {}} /></div></InboxListSearch> }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox() { return <InboxListSearch><InboxListSearch className="own"><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch></InboxListSearch> }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}function Fixed({ children }: { children: unknown }) { return <div style={{ position: 'fixed' }}>{children as never}</div> }\nexport function Inbox() { return <InboxListSearch><Fixed><SearchField aria-label="検索" value="" onChange={() => {}} /></Fixed></InboxListSearch> }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}const wrap = (node: unknown) => <div style={{ position: 'fixed' }}>{node as never}</div>\nexport function Inbox() { return <InboxListSearch>{wrap(<SearchField aria-label="検索" value="" onChange={() => {}} />)}</InboxListSearch> }`)
    expect(audit()).toHaveLength(1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('for・catch・分割代入・巻き上げvarなどあらゆるスコープ束縛による検索枠名の横取りを拒む', () => {
  const root = mkdtempSync(join(tmpdir(), 'pattern-inbox-search-scope-'))
  try {
    const file = 'apps/web/src/v8/demo/inbox-scope.tsx'
    put(root, 'apps/web/src/components/shared/inbox-list.tsx', 'export function InboxListSearch() { return <div /> }')
    put(root, 'apps/web/src/components/shared/search-field.tsx', 'export default function SearchField() { return <div /> }')
    const head = "import { InboxListSearch } from '@/components/shared/inbox-list'\nimport SearchField from '@/components/shared/search-field'\n"
    const audit = () => run({ code: root, only: ['toolbar'] }).code.a.toolbar.filter((hit: { signal: string }) => hit.signal === 'search-alone')

    put(root, file, `${head}export function Inbox() { for (const InboxListSearch of ['div'] as const) { return <InboxListSearch><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch> } return null }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox() { for (let InboxListSearch: 'div' = 'div'; InboxListSearch;) { return <InboxListSearch><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch> } return null }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox(map: Record<string, string>) { for (const InboxListSearch in map) { const Tag = InboxListSearch as 'div'; void Tag; return <InboxListSearch><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch> } return null }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox() { try { throw 'div' } catch (InboxListSearch: any) { return <InboxListSearch><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch> } }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox() { try { throw { InboxListSearch: 'div' } } catch ({ InboxListSearch }: any) { return <InboxListSearch><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch> } }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox({ slot: [InboxListSearch] }: { slot: ['div'] }) { return <InboxListSearch><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch> }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox() { const { box: [InboxListSearch] } = { box: ['div' as const] }; return <InboxListSearch><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch> }`)
    expect(audit()).toHaveLength(1)

    put(root, file, `${head}export function Inbox() { const node = <InboxListSearch><SearchField aria-label="検索" value="" onChange={() => {}} /></InboxListSearch>; var InboxListSearch: any = 'div'; void InboxListSearch; return node }`)
    expect(audit()).toHaveLength(1)

    put(root, file, "import type { InboxListSearch } from '@/components/shared/inbox-list'\nimport SearchField from '@/components/shared/search-field'\nexport function Inbox() { return <InboxListSearch><SearchField aria-label=\"検索\" value=\"\" onChange={() => {}} /></InboxListSearch> }")
    expect(audit()).toHaveLength(1)

    put(root, file, "import { InboxListSearch as SearchSlot } from '@/components/shared/inbox-list'\nimport SearchField from '@/components/shared/search-field'\nexport function Inbox() { return <SearchSlot>{(<SearchField aria-label=\"検索\" value=\"\" onChange={() => {}} />)}</SearchSlot> }")
    expect(audit()).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

