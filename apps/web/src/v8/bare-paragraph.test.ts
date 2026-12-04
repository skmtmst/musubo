import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { findBareParagraphs, findBareParagraphsInSource, unexpectedParagraphs, type BareParagraphException } from '../../../../scripts/structure/bare-paragraph.mjs'

const baselinePath = fileURLToPath(new URL('../../../../scripts/structure/bare-paragraph-baseline.json', import.meta.url))
const baselineBytes = readFileSync(baselinePath)
const baseline = JSON.parse(baselineBytes.toString()) as BareParagraphException[]

describe('段落の文字サイズ', () => {
  it('既存の確認待ち一覧を無断で増やさない', () => {
    expect(createHash('sha256').update(baselineBytes).digest('hex')).toBe('7879bcd134515ab634a6f112785dd032ba6194366025adc7c92b982f106d301c')
    expect(baseline.every(item => item.reason.trim())).toBe(true)
  })

  it('文字の大きさを決めない className だけの段落を見つける', () => {
    const sample = `
      import styles from './sample.module.css'
      import missing from './missing.module.css'
      const plain = 'spacing mt-2'
      const sized = 'mt-1 text-caption'
      export function Sample({ ok, keyName }: { ok: boolean; keyName: string }) {
        return <>
          <p>素の段落</p>
          <p className="spacing">余白だけ</p>
          <p className="mt-1 font-bold text-danger">色と太字だけ</p>
          <p className="text-[#ff0000]">任意の色指定だけ</p>
          <p className={plain}>変数が余白だけ</p>
          <p className={ok ? 'text-body' : 'spacing'}>片側だけサイズなし</p>
          <p className={styles.spacing}>CSSモジュールだが余白だけ</p>
          <p className={styles.hoverOnly}>:hover内だけの指定</p>
          <p className={styles.beforeOnly}>::before内だけの指定</p>
          <p className={styles.nestedOnly}>親セレクター付きの指定</p>
          <p className={styles.responsiveOnly}>@media内だけの指定</p>
          <p className={styles[keyName]}>動的なCSSモジュール名</p>
          <p className={missing.note}>読めないCSSモジュール</p>
          <p className="text-body">本文サイズあり</p>
          <p className="mt-1 text-caption">補足サイズあり</p>
          <p className="text-[14px]">任意のpx指定あり</p>
          <p className="text-[var(--text-body)]">任意の変数指定あり</p>
          <p className={sized}>変数にサイズあり</p>
          <p className={styles.note}>CSSモジュールにfont-sizeあり</p>
          <p className={styles.commaB}>カンマ列挙の単体クラス</p>
          <p className={styles.composed}>composesでfont-size継承</p>
          <p className={styles.srOnly}>CSSモジュールの読み上げ専用</p>
          <p className="sr-only">読み上げ専用</p>
        </>
      }
    `
    const hits = findBareParagraphsInSource(sample, 'sample.tsx', {
      cssFiles: {
        './sample.module.css': `
          .spacing { margin-top: 8px; }
          .hoverOnly:hover { font-size: 12px; }
          .beforeOnly::before { font-size: 12px; }
          .parent .nestedOnly { font-size: 12px; }
          .note { font-size: var(--text-body); }
          .commaA, .commaB { font-size: var(--text-caption); }
          .composed { composes: note; color: var(--color-ink); }
          .srOnly { clip-path: inset(50%); position: absolute; }
          @media (max-width: 600px) { .responsiveOnly { font-size: var(--text-caption); } }
        `,
      },
    })
    expect(hits.map(hit => hit.line)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
  })

  it('文字サイズの指定がない段落を新しく足さない', () => {
    const found = findBareParagraphs()
    const unexpected = unexpectedParagraphs(found, baseline)
    expect(unexpected, '新しい段落に文字サイズを指定してください').toEqual([])
    expect(found.length, '直した段落を確認待ち一覧から外してください').toBe(baseline.reduce((sum, item) => sum + item.count, 0))
  })
})
