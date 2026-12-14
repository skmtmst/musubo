import { expect, it } from 'vitest'
import type { HqBroadcastInput } from '@line-crm/shared'
import { hasUnsavedHqBroadcastInput } from './save-guide-state'
const input = { title: '配信', messageType: 'text', messageContent: 'お知らせ', accountIds: ['a', 'b'], accountTagIds: [], excludedAccountIds: [], audience: { kind: 'all' }, scheduledAt: null } satisfies Omit<HqBroadcastInput, 'requestId'>
it('保存内容のない古い応答でも、未保存と断定せず画面を保つ', () => {
  expect(hasUnsavedHqBroadcastInput(input, undefined)).toBe(false)
})
it('保存済みと同じ入力は依頼番号やキー順序にかかわらず未保存にしない', () => {
  expect(hasUnsavedHqBroadcastInput(input, { requestId: 'saved', scheduledAt: null, audience: { kind: 'all' }, accountIds: ['b', 'a'], accountTagIds: [], excludedAccountIds: [], messageContent: 'お知らせ', messageType: 'text', title: '配信' })).toBe(false)
})
it('本文の変更と補足の削除を検知し、保存済みの入力へ戻すと解除する', () => {
  const saved = { ...input, requestId: 'saved', internalMemo: '社内用' }
  expect(hasUnsavedHqBroadcastInput({ ...input, internalMemo: '社内用', messageContent: '変更' }, saved)).toBe(true)
  expect(hasUnsavedHqBroadcastInput(input, saved)).toBe(true)
  expect(hasUnsavedHqBroadcastInput({ ...input, internalMemo: '社内用' }, saved)).toBe(false)
})
