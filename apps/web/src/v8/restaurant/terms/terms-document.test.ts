import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { TERMS_DOCUMENT } from '@/content/terms/musubo-terms'

const legalSource = readFileSync(new URL('../../../../../../docs/legal/musubo-terms-v0.1-draft.md', import.meta.url), 'utf8')

it('公開本文は原典の全26節を保持し、社内向け法務メモを含めない', () => {
  expect(TERMS_DOCUMENT.sections).toHaveLength(26)
  for (const section of TERMS_DOCUMENT.sections) {
    expect(legalSource).toContain(section.heading)
    expect(legalSource).toContain(section.body)
  }
  expect(JSON.stringify(TERMS_DOCUMENT)).not.toContain('法務確認が必要な箇所')
  expect(legalSource).toContain('## 【法務確認が必要な箇所】')
})
