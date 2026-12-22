import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const panel = readFileSync(join(here, 'customer-info-panel.module.css'), 'utf8')
const rows = readFileSync(join(here, 'customer-info-rows.module.css'), 'utf8')
const rule = (css: string, selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? ''

describe('顧客情報の欄の値の大きさと太さ', () => {
  it('値は項目名と同じ大きさで、中身がある値だけ太字（600）', () => {
    expect(panel).toMatch(/--customer-info-value-size: var\(--customer-info-label-size\);/)
    expect(panel).toMatch(/--customer-info-value-weight: 600;/)
    expect(rule(panel, '.value')).toContain('font-weight: var(--customer-info-value-weight')
    expect(rule(rows, '.rows > dd')).toContain('font-weight: var(--customer-info-value-weight')
  })
  it('中身が無い値はふつうの太さ', () => {
    expect(rule(panel, '.emptyValue')).toContain('font-weight: 400')
  })
})
