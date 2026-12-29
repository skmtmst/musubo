import { expect, it } from 'vitest'
import { extractApiErrorData } from './errors'

it('preserves the conflict reason for the confirmation screen', () => {
  expect(extractApiErrorData(JSON.stringify({ error: 'closure_conflict', reason: '臨時休業・貸切と重なります' }))).toEqual({ reason: '臨時休業・貸切と重なります' })
})

it('承認期限の失敗案内を既存の表示へ渡す', async () => {
  const { extractApiErrorMessage } = await import('./errors')
  expect(extractApiErrorMessage(JSON.stringify({ error: 'approval_expired', message: '期限を過ぎたため承認できません' }), 409)).toBe('期限を過ぎたため承認できません')
})
