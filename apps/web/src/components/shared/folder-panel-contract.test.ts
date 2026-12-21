import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FOLDER_RAIL_STYLE, FOLDER_RAIL_WIDTH } from './folder-panel'

const CSS = readFileSync(join(__dirname, 'folder-panel.module.css'), 'utf8')

describe('共通フォルダ欄', () => {
  it('テンプレート画面の252px幅を全画面用の1値として公開する', () => {
    expect(FOLDER_RAIL_WIDTH).toBe('15.75rem')
    expect((FOLDER_RAIL_STYLE as Record<string, string>)['--folder-rail-width']).toBe('15.75rem')
  })

  it('タッチ端末では操作メニューを常に出す', () => {
    expect(CSS).toMatch(/@media \(hover: none\)[\s\S]*?\.menuButton \{ opacity: 1; \}/)
  })
})
