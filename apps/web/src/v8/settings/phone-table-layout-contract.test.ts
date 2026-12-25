import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8')

describe('スマホ幅の設定の表', () => {
  it('ユーザー一覧は列の幅をそのまま渡し、共通の横送りの形を効かせる', () => {
    // 列をCSSの変数1つにまとめると、共通の表が「名前以外の列」を取り出せず、行が重なる。
    expect(read('staff/staff.tsx')).toContain("columns: 'minmax(0, 1fr) var(--tpl-sa-staff-role-w) var(--tpl-sa-staff-last-w) var(--tpl-sa-staff-menu-w)'")
  })

  it('予約サイトの表は、隠した3列の幅も残さない', () => {
    const phone = read('booking-media/screen.module.css').match(/@media \(max-width: 600px\) \{(.*)\}/)?.[1] ?? ''
    expect(phone).toContain('.table .stateCell, .table col:nth-child(n + 2):nth-child(-n + 4) { display: none; }')
  })
})
