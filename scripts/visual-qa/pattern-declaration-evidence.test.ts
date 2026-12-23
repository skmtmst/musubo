import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
// @ts-expect-error 監査の実装はJS。
import { loadCatalog, scanCodeFile } from './v8-pattern-audit.mjs'

describe('見本の宣言そのものの証拠', () => {
  it('画面の中の真偽値は見本と数えず、JSXを描く同名の関数は残す', () => {
    const pattern = loadCatalog().patterns.find((p: { id: string }) => p.id === 'phone-preview')
    const scan = (body: string) => scanCodeFile(pattern, 'apps/web/src/v8/demo/settings.tsx', `export function Screen() { ${body}; return <div>設定</div> }`).filter((hit: { signal: string }) => hit.signal === 'own-phone')
    expect(scan("const withoutPreview = tab === 'staff'")).toHaveLength(0)
    expect(scan('const OwnPreview = () => <div>見本を手書き</div>')).toHaveLength(1)
    expect(scan('function OwnPreview() { return <div>見本を手書き</div> }')).toHaveLength(1)
    expect(scanCodeFile(pattern, 'apps/web/src/v8/demo/settings.tsx', 'export const OwnPreview = () => <div>見本を手書き</div>')).toHaveLength(1)
  })
})

it('正のプレビューを共通の詳細パネルに組み合わせた場合だけ自作から除き、隣の手書きは残す', () => {
  const pattern = loadCatalog().patterns.find((p: { id: string }) => p.id === 'phone-preview')
  const imports = "import DetailPanel from '@/components/shared/detail-panel'; import MessagePhonePreview from '@/components/shared/message-phone-preview';"
  const scan = (jsx: string, prefix = imports) => scanCodeFile(pattern, 'apps/web/src/v8/demo/row.tsx', `${prefix} export function RowPreview(){return ${jsx}}`, undefined, resolve('.'))
  expect(scan('<DetailPanel><MessagePhonePreview /></DetailPanel>')).toHaveLength(0)
  expect(scan('<DetailPanel><MessagePhonePreview /><div>自作の枠</div></DetailPanel>')).toHaveLength(1)
  expect(scan('<DetailPanel style={{width:300}}><MessagePhonePreview /></DetailPanel>')).toHaveLength(1)
  expect(scan('<DetailPanel {...props}><MessagePhonePreview /></DetailPanel>')).toHaveLength(1)
  expect(scan('<DetailPanel><MessagePhonePreview /></DetailPanel>', imports.replace("@/components/shared/message-phone-preview", './fake-preview'))).toHaveLength(1)
})
