import { describe, expect, it, vi } from 'vitest'
import { ApiError, NETWORK_FAILURE_MESSAGE } from '@/lib/api/transport/errors'
import { describeDuplicateFailure, duplicatedMessage, requestDuplicate } from './duplicate-request'

const sendTwice = async (signature: string, first: () => Promise<unknown>) => {
  const keys: string[] = []
  const send = vi.fn(async (key: string) => { keys.push(key); return (keys.length === 1 ? await first() : { success: true, data: 'copy' }) as never })
  await requestDuplicate(signature, send).catch(() => null)
  await requestDuplicate(signature, send)
  return keys
}

describe('複製の操作の鍵', () => {
  it.each([
    ['通信できない', () => Promise.reject(new Error(NETWORK_FAILURE_MESSAGE))],
    ['500', () => Promise.reject(new ApiError(500))],
    ['503', () => Promise.reject(new ApiError(503))],
    ['408', () => Promise.reject(new ApiError(408))],
  ])('作れたか分からない失敗（%s）の後は、同じ鍵を送る', async (label, first) => {
    const [a, b] = await sendTwice(`unknown:${label}`, first)
    expect(b).toBe(a)
  })
  it.each([
    ['成功', () => Promise.resolve({ success: true, data: 'copy' })],
    ['success:false', () => Promise.resolve({ success: false, error: '断る' })],
    ['409', () => Promise.reject(new ApiError(409))],
    ['410', () => Promise.reject(new ApiError(410))],
    ['422', () => Promise.reject(new ApiError(422))],
  ])('結果が確かな時（%s）の後は、新しい鍵を送る', async (label, first) => {
    const [a, b] = await sendTwice(`known:${label}`, first)
    expect(b).not.toBe(a)
  })
  it('別の複製には別の鍵を送る', async () => {
    const keys: string[] = []
    for (const signature of ['scenario:a:名前', 'scenario:b:名前', 'scenario:a:別の名前']) {
      await requestDuplicate(signature, async (key) => { keys.push(key); throw new Error(NETWORK_FAILURE_MESSAGE) }).catch(() => null)
    }
    expect(new Set(keys).size).toBe(3)
  })
})

describe('複製できなかった理由', () => {
  it('分からない失敗は、確かめる場所を添えて確認できないと伝える', () => {
    expect(describeDuplicateFailure(new ApiError(500), 'この通のコピー', '通の並び')).toBe('この通のコピーを作れたか確認できませんでした。通の並びを確かめて、無ければもう一度複製してください。')
  })
  it('断られた理由・権限・混み合いは、それぞれの言葉で伝える', () => {
    expect(describeDuplicateFailure(new ApiError(422, 'タグが見つかりません。'), '「A」')).toBe('タグが見つかりません。')
    expect(describeDuplicateFailure(new ApiError(403), '「A」')).toContain('権限がありません')
    expect(describeDuplicateFailure(new ApiError(429, '混雑', undefined, { retryAfterSeconds: 5 }), '「A」')).toContain('5秒ほど待って')
  })
})

it('元のフォルダが使えず未分類に入れた時だけ、作れたことに添えて伝える', () => {
  expect(duplicatedMessage('複製しました', false)).toBe('複製しました')
  expect(duplicatedMessage('複製しました', true)).toBe('複製しました。元のフォルダが使えないため、未分類に入れました')
})
