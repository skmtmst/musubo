import { describe, expect, it } from 'vitest'
import type { FriendAddRule } from '@/lib/api'
import { actionSummaryText, firstSendText, idempotencyKeyFor } from './flow'

const rule = (definition: Partial<FriendAddRule['definition']> = {}, patch: Partial<FriendAddRule> = {}) => ({
  friendKind: 'first_time',
  definition: {
    routeIds: [], scenarioId: null, messageType: 'text', messageText: 'こんにちは', timing: 'immediate',
    actions: [], friendCondition: '', activeFrom: null, activeUntil: null, ...definition,
  },
  ...patch,
}) as FriendAddRule

describe('友だち追加URLの決まりの確認（V8）の決まり', () => {
  it('二重公開を防ぐ鍵は 管理画面 と同じ作り（アカウントと版）', () => {
    expect(idempotencyKeyFor({ accountId: 'acc', versionId: 'v1' })).toBe('friend-add-publish-acc-v1')
  })

  it('最初に送るもの・あわせて行うことの要約', () => {
    expect(firstSendText(rule())).toBe('テキスト 5字・追加してすぐ')
    expect(firstSendText(rule({ returningMode: 'none' }, { friendKind: 'returning' }))).toBe('配信なし（あわせて行うことだけ）')
    expect(actionSummaryText(rule({ scenarioId: 's1', actions: [{ type: 'add_tag', label: 'タグ' }] }))).toBe('タグ・シナリオの2つ')
    expect(actionSummaryText(rule())).toBe('なし')
  })
})


it.each(['constructor', 'toString', '__proto__', 'future'])('知らない初回案内の種類 %s は確認できないと表示する', messageType => {
  expect(firstSendText(rule({ messageType: messageType as FriendAddRule['definition']['messageType'] }))).toBe('種類を確認できません・追加してすぐ')
})
