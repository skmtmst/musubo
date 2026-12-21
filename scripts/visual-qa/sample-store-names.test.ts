import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('撮影用の固定データは実在の店に見える旧名称を使わない', () => {
  const roots = process.env.VISUAL_QA_FIXTURE_ROOT ? [process.env.VISUAL_QA_FIXTURE_ROOT] : [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(new URL('../../apps/liff/scripts/', import.meta.url)), fileURLToPath(new URL('../../apps/web/scripts/v8-guard/', import.meta.url))]
  const files = roots.flatMap(root => readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(mjs|js|json|ts|tsx|sh|py|css|html|md|yaml|yml)$/.test(entry.name) && join(entry.parentPath, entry.name) !== fileURLToPath(import.meta.url))
    .map(entry => join(entry.parentPath, entry.name)))
  // 店舗・会社・アカウントの名称を対象にし、「自然」や NEN 専用機能・商品は除く。
  const oldNames = [
    /然[\s-]*NEN[\s-]*TEST/i,
    /然[\s-]*(?:NEN[\s-]*)?(?:本店|渋谷|表参道|中目黒|新宿|恵比寿|吉祥寺|二子玉川|本部|相談窓口|ヨガスタジオ|公式サイト|オンラインショップ|来店スタンプカード|イベント|テスト)/,
    /株式会社\s*然|然フード|Hair Salon\s*然|["'＞>]然(?:[\s-]*NEN[\s-]*)?["'＜<]/,
    /["']然(?!\s*鹿肉)[^"'\n]*/,
    /[（｜]然[）"']|然\s+nen/i,
    /(?:basicId|username|channelId)["']?\s*:\s*["']@?nen[-_]/i,
    /nen-shop\.jp|nen-petfood\.(?:jp|com)|nen-line-stg\.skmtmst\.workers\.dev|lin\.ee\/nen-official|g\.page\/nen-ginza|locations\/nen-|nen\.musubo\.jp|musubo\.jp\/webhook\/nen|cid=nen-|nen-store\.myshopify\.com|(?:hotpepper\.jp\/strJ|tabelog\.com\/tokyo\/|r\.gnavi\.co\.jp\/abc|retty\.me\/area\/|restaurant\.ikyu\.com\/123)/,
  ]
  const namedField = /(?:["']?\b(?:name|label|accountName|displayName|lineAccountName|storeName|store_name|tenantName|tenant_name|organizationName|venue_name|pageName|locationTitle|text)\b["']?)\s*:\s*(["'])([^"'\n]*)\1/g
  const matches = files.flatMap(path => {
    const source = readFileSync(path, 'utf8')
    const fixed = oldNames.flatMap(pattern => {
      const match = source.match(pattern)
      return match ? [`${path}: ${match[0]}`] : []
    })
    const fields = [...source.matchAll(namedField)].flatMap(match => {
      const value = match[2]
      if (/^然\s*鹿肉/.test(value)) return [] // NEN 専用の見本商品名
      return /(?<![自突当天偶必])然/.test(value) ? [`${path}: ${value}`] : []
    })
    return [...fixed, ...fields]
  })
  expect(matches).toEqual([])
})
