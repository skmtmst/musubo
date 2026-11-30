import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  precheckBlocked,
  precheckNext,
  readPrecheckAnswers,
  type PrecheckAnswers,
  type PrecheckAt,
} from './precheck'

describe('account-new/precheck の未知キー・プロトタイプ鍵保護', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('未知の質問キーで「質問 0」を出さず、次遷移も null で止める', () => {
    expect(precheckNext('q3' as unknown as PrecheckAt, { q3: 'yes' } as unknown as PrecheckAnswers)).toBeNull()
    expect(precheckBlocked('q2', { q2: 'yes' }, null as unknown as Record<string, boolean>)).toBe(true)
    expect(readPrecheckAnswers(['yes'])).toEqual({})
  })

})
