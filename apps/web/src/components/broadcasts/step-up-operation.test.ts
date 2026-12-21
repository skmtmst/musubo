import { expect, it, vi } from 'vitest'
import { ApiError, describeSaveFailure } from '@/lib/api'
import { retryWithStepUp, StepUpCancelled } from './step-up-operation'

const required = () => new ApiError(401, 'API error: 401', 'STEP_UP_REQUIRED')
it('再試行も本人確認要求なら2回目の窓や3回目の送信はしない', async () => {
  const operation = vi.fn().mockRejectedValue(required())
  const gate = vi.fn().mockResolvedValue('grant')
  await expect(retryWithStepUp(operation, gate)).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' })
  expect(operation.mock.calls).toEqual([[], ['grant']])
  expect(gate).toHaveBeenCalledTimes(1)
})
it('キャンセルと対象の切り替えで再送信しない', async () => {
  for (const cancel of [true, false]) {
    let current = true
    const operation = vi.fn().mockRejectedValue(required())
    const gate = vi.fn(async () => { if (!cancel) current = false; return cancel ? null : 'grant' })
    await expect(retryWithStepUp(operation, gate, 'broadcast.send', () => current)).rejects.toBeInstanceOf(StepUpCancelled)
    expect(operation).toHaveBeenCalledTimes(1)
  }
})
it('401以外の428でも目的に合う確認を行う', async () => {
  const operation = vi.fn().mockRejectedValueOnce(new ApiError(428, 'API error: 428', 'STEP_UP_REQUIRED')).mockResolvedValue('done')
  const gate = vi.fn().mockResolvedValue('approval-grant')
  expect(await retryWithStepUp(operation, gate, 'broadcast.approval')).toBe('done')
  expect(gate).toHaveBeenCalledWith('broadcast.approval', '一斉配信を承認する')
})
it('共通の失敗案内で本人確認と通常のログイン切れを分ける', () => {
  expect(describeSaveFailure(required())).toContain('本人確認')
  expect(describeSaveFailure(required())).not.toContain('ログイン')
  expect(describeSaveFailure(new ApiError(401, 'API error: 401'))).toContain('ログインの状態が切れ')
})
