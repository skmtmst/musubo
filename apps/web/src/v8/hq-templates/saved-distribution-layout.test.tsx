// @vitest-environment happy-dom
/*
 * 保存後の「アカウントに配りますか？」ダイアログのレイアウト検証。
 * 配布対象タグは下の帯（選択件数の横）に配置し、一覧枠へ負の余白や絶対位置で重ねない。
 * 幅（1152・1440）に依らず重ならないよう、配置場所と CSS の両方を検証する。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import SavedDistributionDialog from './saved-distribution-dialog'

afterEach(cleanup)
const folder = { id: 'f', name: '直営店', color: '#2563eb', displayOrder: 0 }
const accounts = [{ id: 'a', name: '然 -NEN- 本店' }, { id: 'b', name: '然 -NEN- 渋谷店' }]
const props = {
  accounts, folders: { folders: [folder] as never, membership: new Map([['a', { folderId: 'f', folder: folder as never }], ['b', { folderId: null, folder: null }]]), failed: false },
  selected: ['a'], onChange: () => {}, filter: 'all', onFilter: () => {}, search: '', onSearch: () => {},
  received: [], receivedFailed: false, busy: false, onLater: () => {}, onDistribute: () => {},
}

describe('保存後に配る窓の配るもの（タグの札）', () => {
  it('配布するアカウントと環境を確認できる', () => {
    const view = render(<SavedDistributionDialog {...props} />)
    expect(screen.getByText('環境')).toBeTruthy()
    expect(screen.getByText('対象アカウント数')).toBeTruthy()
    expect(screen.getByText('1件')).toBeTruthy()
    expect(screen.getByTitle('然 -NEN- 本店（a）')).toBeTruthy()
    view.rerender(<SavedDistributionDialog {...props} selected={['b']} />)
    expect(screen.getByTitle('然 -NEN- 渋谷店（b）')).toBeTruthy()
    expect(screen.queryByTitle('然 -NEN- 本店（a）')).toBeNull()
  })
  for (const width of [1152, 1440]) {
    it(`${width}：配るものは下の帯の選んだ数の横にあり、一覧の中には無い`, async () => {
      window.innerWidth = width
      render(<SavedDistributionDialog {...props} notice={<span data-testid="tag-pill">あ</span>} />)
      const pill = await screen.findByTestId('tag-pill')
      const info = pill.closest('[data-distribution-notice]')
      expect(info).toBeTruthy()
      expect(info!.textContent).toContain('選んだ 1 アカウント')
      expect(pill.closest('section[aria-label="配るアカウント"]')).toBeNull()
      // フォルダの横のチェック・未配布の札はそのまま。
      expect(screen.getByRole('checkbox', { name: '直営店をまとめて選ぶ' })).toBeTruthy()
      expect(screen.getAllByText('未配布').length).toBe(2)
    })
  }

  it('対象確認に左右の余白を持ち、アカウント一覧が窓の幅いっぱいに広がる', () => {
    render(<SavedDistributionDialog {...props} />)
    const content = document.querySelector('[data-dialog-content]')
    expect(content?.getAttribute('data-content-layout')).toBe('form')
    const summary = document.querySelector('[data-distribution-summary]')
    expect(summary).toBeTruthy()
    expect(summary?.textContent).toContain('対象アカウント数')
    expect(summary?.textContent).toContain('環境')
    expect(summary?.closest('[data-dialog-content]')?.getAttribute('data-content-layout')).toBe('form')
  })

  it('窓・選ぶ部分の CSS に負の余白・絶対位置を置かない', () => {
    for (const file of ['saved-distribution-dialog.module.css', '../../components/shared/entity-picker.module.css']) {
      // 欄全体のクリック層と視覚非表示radioは一覧の重なりとは無関係。
      const css = readFileSync(join(__dirname, file), 'utf8').replace(/\.(?:fieldTrigger|cardRadio)\s*\{[^}]*\}/g, '')
      expect(css).not.toMatch(/margin[^;]*:\s*-|position:\s*absolute/)
    }
  })
})
