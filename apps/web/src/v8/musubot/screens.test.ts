import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

/** 目印が画面側で変わると、むすぼんが出てしまう。変わった時に気づけるようにする。 */
describe('リッチメッセージの画面を見分ける目印', () => {
  it('作る・直す窓の名前の欄', () => {
    expect(read('../template-edit/rich.tsx')).toContain('id="te-rich-name"')
  })
  it('店と統括の一覧のタブ、統括の詳細の種類', () => {
    expect(read('../templates/list.tsx')).toMatch(/label: 'リッチメッセージ'.*current: activeSection === 'rich_message'/)
    expect(read('../hq-templates/store-list-options.ts')).toContain("{ kind: 'rich_message', label: 'リッチメッセージ'")
    expect(read('../hq-templates/detail.tsx')).toContain('<dt>種類</dt><dd>{kindLabel}</dd>')
  })
})
