import { readApiSource } from '../../../scripts/test-api-source.mjs'
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { NEN_CAMPAIGN_SETTINGS } from '../../../../../scripts/visual-qa/fixtures.mjs'
import { mockFetch } from '../../../scripts/v8-guard/mock-local.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..')
// Web側のTypeScript型定義とWorker側のペイロード組み立ての鍵一致は実行時DOMでは検証できないため静的照合を維持する。
const read = (relative: string): string => readFileSync(path.join(repoRoot, relative), 'utf8')
const readApi = (relative: string): string => readApiSource(path.join(repoRoot, relative), 'utf8')

function sortedKeys(values: Iterable<string>): string[] {
  return [...new Set(values)].sort()
}

function typeKeys(): string[] {
  const source = readApi('apps/web/src/lib/api.ts')
  const block = source.match(/export type NenCampaignSetting = \{([\s\S]*?)\n\}/)
  if (!block) throw new Error('NenCampaignSetting が見つかりません')
  return sortedKeys(
    [...block[1].matchAll(/^  (\w+)\??:/gm)].map((found) => found[1]),
  )
}

function workerKeys(): string[] {
  const source = read('apps/worker/src/routes/nen-campaigns.ts')
  const block = source.match(/function toCampaignSettingPayload\(row: CampaignRow\) \{([\s\S]*?)\n\}/)
  if (!block) throw new Error('settings の組み立てが見つかりません')
  return sortedKeys([
    ...[...block[1].matchAll(/^    (\w+): row\./gm)].map((found) => found[1]),
    'formIssue',
  ])
}

function fixtureKeys(): string[][] {
  const items = NEN_CAMPAIGN_SETTINGS as Array<Record<string, unknown>>
  if (items.length === 0) throw new Error('見本が空です')
  return items.map((item) => sortedKeys(Object.keys(item)))
}

function typeActionKinds(): string[] {
  const source = readApi('apps/web/src/lib/api.ts')
  const block = source.match(/export type NenCampaignAfterAction =([\s\S]*?)\n\nexport type/)
  if (!block) throw new Error('NenCampaignAfterAction が見つかりません')
  return sortedKeys(
    [...block[1].matchAll(/kind: '([^']+)'/g)].map((found) => found[1]),
  )
}

describe('NEN設定の画面型・実口・見本・モックの鍵一致', () => {
  it('画面の型と実口の鍵が一致する', () => {
    expect(workerKeys()).toEqual(typeKeys())
  })

  it('見本の全件が画面の型と同じ鍵を持つ', () => {
    const expected = typeKeys()
    for (const keys of fixtureKeys()) {
      expect(keys).toEqual(expected)
    }
  })

  it('模擬APIは見本と同じ形のNEN設定を返す', async () => {
    const res = await mockFetch('GET', '/api/nen-campaigns/settings?lineAccountId=visual-qa-account')
    expect(res.status).toBe(200)
    const body = JSON.parse(res.body) as { success: boolean; data: unknown[] }
    expect(body.success).toBe(true)
    expect(body.data).toEqual(NEN_CAMPAIGN_SETTINGS)
  })

  it('afterActions の種類が型と見本で一致する', () => {
    const kinds = typeActionKinds()
    const seen = sortedKeys(
      (NEN_CAMPAIGN_SETTINGS as Array<{ afterActions?: Array<{ kind: string }> }>)
        .flatMap((item) => item.afterActions ?? [])
        .map((action) => action.kind),
    )
    expect(seen).toEqual(kinds)
  })

  it('review_request は2種類の後続動作を持つ', () => {
    const review = (NEN_CAMPAIGN_SETTINGS as Array<{
      campaignKey: string
      afterActions?: Array<{ kind: string }>
    }>).find((item) => item.campaignKey === 'review_request')
    if (!review) throw new Error('見本に review_request がありません')
    expect(sortedKeys((review.afterActions ?? []).map((action) => action.kind)))
      .toEqual(['award_mileage', 'open_form'])
  })
})
