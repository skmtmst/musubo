import { test } from 'vitest'
import assert from 'node:assert/strict'
// @ts-expect-error ブラウザ検査の道具は素のJSで型定義を持たない。
import { waitForDateVisibility, fetchPreviewRoute } from '../../apps/web/scripts/v8-guard/preview-readiness.mjs'

test('日付の復元は100msを超えて配置が遅れても実際に見えるまで待つ', async () => {
  const started = Date.now()
  await waitForDateVisibility(async () => Date.now() - started >= 180, true)
  assert.ok(Date.now() - started >= 180)
})
test('日付が隠れたままなら復元成功にしない', async () => {
  await assert.rejects(waitForDateVisibility(async () => false, true, 250))
  await waitForDateVisibility(async () => false, false)
})
test('見本の通信切断は1回だけ取り直して元の応答を返す', async () => {
  let calls = 0
  const response = { css: 'original' }
  assert.equal(await fetchPreviewRoute({ fetch: async () => {
    if (++calls === 1) throw new Error('route.fetch: read ECONNRESET')
    return response
  } }), response)
  assert.equal(calls, 2)
})
test('切断が続けば2回で失敗し、別の通信エラーは再試行しない', async () => {
  for (const [message, expectedCalls] of [['ECONNRESET', 2], ['ETIMEDOUT', 1]] as const) {
    let calls = 0
    await assert.rejects(fetchPreviewRoute({ fetch: async () => { calls++; throw new Error(message) } }), new RegExp(message))
    assert.equal(calls, expectedCalls)
  }
})
