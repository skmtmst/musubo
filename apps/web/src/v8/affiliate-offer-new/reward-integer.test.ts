/*
 * 案件の報酬は整数のみ受け付け、小数や負の数は送信前に日本語エラーで止める。
 */
import { describe, expect, it } from 'vitest'
import { rewardIntegerError } from './create'

describe('案件の報酬の数の断り方', () => {
  it('小数の報酬額・報酬マイルを日本語で止める', () => {
    expect(rewardIntegerError('100.5', 'amount')).toBe('報酬額は小数ではなく、1円単位の整数で入力してください')
    expect(rewardIntegerError('3.2', 'miles')).toBe('報酬マイルは小数ではなく、整数で入力してください')
  })

  it('空欄・0・整数は通し、負の数は止める', () => {
    expect(rewardIntegerError('', 'amount')).toBeNull()
    expect(rewardIntegerError('0', 'amount')).toBeNull()
    expect(rewardIntegerError('2000', 'amount')).toBeNull()
    expect(rewardIntegerError('-1', 'miles')).toBe('報酬マイルは0以上で入力してください')
  })


})
