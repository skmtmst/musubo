// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import ExportSizeChip from './export-size-chip'

/*
 * 書き出す大きさの札（★BG-B `qIp42` → `X2oLn` 下部追従バーの中ほど `WDJak`）。
 *
 * 2026-10-07 の差し戻し: 薄い文字だけで出していて、絵の
 * 「薄い緑の丸い札＋切り抜きの絵＋濃い緑の小さな太字」と違っていた。
 * 絵の値（`$accent-soft` / `$radius-full` / 6・12 / 間6 / 14px / `$size-micro` / 600）を
 * ここで見張る。文字の見た目を薄い文字へ戻すとこの試験が落ちる。
 */
afterEach(cleanup)

const CSS = fs.readFileSync(path.join(__dirname, 'export-size-chip.module.css'), 'utf8')
const CHIP = CSS.match(/\.chip \{([^}]*)\}/s)?.[1] ?? ''

describe('書き出す大きさの札', () => {
  it('寸法の文を出す', () => {
    render(<ExportSizeChip text="1040 × 1040 で書き出します" />)
    expect(screen.getByText('1040 × 1040 で書き出します')).toBeTruthy()
  })

  it('札の中に絵を置く（`c5NlW`）', () => {
    const { container } = render(<ExportSizeChip text="1080 × 1920 で書き出します" />)
    // lucide の `crop`。読み上げには出さない（文のほうを読ませる）。
    const icon = container.querySelector('svg')
    expect(icon).toBeTruthy()
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
  })

  it('用途が未選択（空文字）なら何も描かない', () => {
    const { container } = render(<ExportSizeChip text="" />)
    expect(container.textContent).toBe('')
    expect(container.querySelector('svg')).toBeNull()
  })

  it('絵の値どおりの札にする（薄い文字に戻さない）', () => {
    expect(CHIP).toMatch(/background:\s*var\(--color-accent-soft\)/)
    expect(CHIP).toMatch(/color:\s*var\(--color-accent-deep\)/)
    expect(CHIP).toMatch(/border-radius:\s*var\(--radius-pill\)/)
    expect(CHIP).toMatch(/padding:\s*6px 12px/)
    expect(CHIP).toMatch(/gap:\s*6px/)
    expect(CHIP).toMatch(/font-size:\s*var\(--text-micro\)/)
    expect(CHIP).toMatch(/font-weight:\s*600/)
    // 薄い文字（`$ink-faint`）や本文サイズへ戻っていないこと。
    expect(CHIP).not.toMatch(/--color-ink-faint/)
    expect(CHIP).not.toMatch(/font-size:\s*var\(--text-caption\)/)
    // 絵 14×14。
    expect(CSS).toMatch(/\.icon \{[^}]*width:\s*14px/s)
    expect(CSS).toMatch(/\.icon \{[^}]*height:\s*14px/s)
  })
})

import StickyBar from '@/components/shared/sticky-bar'
import Button from '@/components/shared/button'

describe('札の置き場所と禁止パターン', () => {
  const v8 = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'v8/hq-banners/project.tsx'), 'utf8')

  it('下部追従バーの中ほどにExportSizeChipと生成をやめるボタンを配置できる', () => {
    render(
      <StickyBar
        status="1枚中0枚できました"
        info={<ExportSizeChip text="1080 × 1920 で書き出します" />}
        actions={<Button>生成をやめる</Button>}
      />,
    )
    expect(screen.getByText('1080 × 1920 で書き出します')).toBeTruthy()
    expect(screen.getByRole('button', { name: '生成をやめる' })).toBeTruthy()
    expect(v8).not.toMatch(/styles\.panelFoot/)
    expect(v8).not.toMatch(/styles\.hint\}>\{exportSizeText/)
    expect(v8).not.toMatch(/styles\.full/)
    expect(v8).not.toMatch(/>止める</)
    expect(v8).not.toMatch(/'1040 × 1040 で書き出します'/)
  })
})
