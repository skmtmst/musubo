// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ActionMenu from './action-menu'
import { RowActions } from './row-actions'

const read = (name: string) => readFileSync(join(__dirname, name), 'utf8')

afterEach(cleanup)

describe('RowActions 一覧の操作の共通ルール', () => {
  it('詳細と「…」を出し、編集は閉じた行に出さない', () => {
    const html = renderToStaticMarkup(
      <RowActions
        subjectName="来店お礼"
        detail={{ href: '/templates/detail?id=t1' }}
        edit={{ onClick: vi.fn() }}
        menuItems={[{ id: 'copy', label: '複製する', onSelect: vi.fn() }]}
      />,
    )
    expect(html).toContain('詳細')
    expect(html).not.toContain('編集')
    expect(html).toContain('来店お礼のその他操作')
    expect(html).toContain('aria-expanded="false"')
  })

  it('権限で許可されない編集は出さず、全行にその他操作の入口を残す', () => {
    const html = renderToStaticMarkup(
      <RowActions subjectName="閲覧のみ" detail={{ href: '/x' }} />,
    )
    expect(html).toContain('詳細')
    expect(html).not.toContain('編集')
    expect(html).toContain('その他操作')
  })

  it('行き先が役割と違うときはラベルを明記できる', () => {
    const html = renderToStaticMarkup(
      <RowActions detail={{ label: '飼い主', href: '/friends/detail?id=f1' }} />,
    )
    expect(html).toContain('飼い主')
    expect(html).toContain('href="/friends/detail?id=f1"')
  })

  it('メニューを開くと編集・通常操作の後に区切り線を挟んで破壊的操作を赤で末尾に出す', () => {
    const onDelete = vi.fn()
    render(
      <RowActions
        subjectName="来店お礼"
        detail={{ href: '/templates/detail?id=t1' }}
        edit={{ onClick: vi.fn() }}
        menuItems={[{ id: 'copy', label: '複製する', onSelect: vi.fn() }]}
        destructiveItem={{ id: 'del', label: '削除する', onSelect: onDelete }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '来店お礼のその他操作' }))
    const items = screen.getAllByRole('menuitem')
    expect(items.map((el) => el.textContent?.trim())).toEqual(['編集する', '複製する', '削除する'])
    expect(items.at(-1)?.className).toMatch(/danger/)
    expect(document.querySelector('[role="separator"], hr, [class*="divider"]')).not.toBeNull()
    fireEvent.click(items.at(-1)!)
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(read('row-actions.tsx')).not.toMatch(/text-accent|text-danger[^s]/)
  })

  it('押せない操作は無効状態と具体的な理由をメニューに出す', () => {
    const html = renderToStaticMarkup(
      <ActionMenu
        open
        inline
        onClose={vi.fn()}
        items={[
          { id: 'del', label: '削除する', tone: 'danger', disabled: true, disabledReason: '公開中のため先に停止してください', onSelect: vi.fn() },
        ]}
      />,
    )
    expect(html).toContain('削除する')
    expect(html).toContain('公開中のため先に停止してください')
    expect(html).toContain('disabled=""')
  })

  it('タッチ端末では「⋯」を含む操作領域を44pxにする', () => {
    const css = read('row-actions.module.css')
    expect(css).toMatch(/@media \(pointer: coarse\)\s*{[^}]*\.action\s*{[^}]*width:\s*44px/s)
    expect(css).toMatch(/@media \(pointer: coarse\)\s*{[^}]*\.action\s*{[^}]*height:\s*44px/s)
  })

  it('操作の並びは縮めず折り返さない', () => {
    const css = read('row-actions.module.css')
    expect(css).toMatch(/\.rowActions\s*{[^}]*white-space:\s*nowrap/s)
    expect(css).toMatch(/\.rowActions\s*{[^}]*position:\s*relative/s)
  })

  it('項目がない行も同じその他操作の入口を持つ', () => {
    const without = renderToStaticMarkup(<RowActions subjectName="送信済み" detail={{ href: '/broadcasts/detail?id=s1' }} />)
    const withMenu = renderToStaticMarkup(<RowActions detail={{ href: '/broadcasts/detail?id=d1' }} menuItems={[{ id: 'copy', label: '複製する', onSelect: vi.fn() }]} />)
    for (const html of [without, withMenu]) {
      expect(html).toContain('data-row-menu')
      expect(html).not.toContain('data-more-placeholder')
    }
  })
})
