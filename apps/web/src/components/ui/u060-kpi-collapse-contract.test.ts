// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import KpiCollapse from './kpi-collapse'
import KpiBand from '../shared/kpi-band'
import KpiCard from '../shared/kpi-card'

afterEach(cleanup)

describe('KPIの折りたたみ部品と数の帯の実描画', () => {
  it('KpiCollapseは初期状態で先頭2件以外を狭幅非表示にし、開閉ボタンで展開・折りたたみできる', () => {
    const { container } = render(
      React.createElement(KpiCollapse, { gridClassName: 'grid-cols-4' },
        React.createElement('div', { key: '1' }, '指標1'),
        React.createElement('div', { key: '2' }, '指標2'),
        React.createElement('div', { key: '3' }, '指標3'),
        React.createElement('div', { key: '4' }, '指標4'),
      ),
    )
    expect(container.querySelector('[data-kpi-strip][data-kpi-presentation="band"]')).not.toBeNull()
    expect(container.querySelectorAll('.max-sm\\:hidden')).toHaveLength(2)

    const toggleBtn = screen.getByRole('button', { name: '残り2件の集計を見る' })
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
    expect(toggleBtn.parentElement?.className).toContain('sm:hidden')

    fireEvent.click(toggleBtn)
    expect(screen.getByRole('button', { name: '集計を閉じる' }).getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('.max-sm\\:hidden')).toHaveLength(0)
  })

  it('共通KpiBandとKpiCardは帯の属性を描画する', () => {
    const { container } = render(
      React.createElement(KpiBand, null,
        React.createElement(KpiCard, { presentation: 'band', title: '総数', value: 10, unit: '件', detail: '説明' }),
        React.createElement(KpiCard, { presentation: 'band', title: '有効', value: 8, unit: '件', detail: '説明' }),
      ),
    )
    expect(container.querySelector('[data-kpi-strip][data-kpi-presentation="band"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-design-version="v8"]')).toHaveLength(2)
  })
})

describe('V8の数の帯とメンバー一覧', () => {
  const read = (path: string) => readFileSync(join(__dirname, '..', '..', path), 'utf8')

  it('ウェビナーは数の帯を狭い幅で1列にする', () => {
    expect(read('components/shared/kpi-card.module.css')).toMatch(/@media \(max-width: 639px\)[\s\S]*?grid-template-columns: minmax\(0, 1fr\)/)
  })

  it('自動応答V8は集計を共通の数の帯へ渡す', () => {
    const css = read('components/shared/kpi-band-v8.css')
    expect(css).toMatch(/@media \(max-width: 639px\)[\s\S]*?grid-auto-flow: row;/)
  })
})
