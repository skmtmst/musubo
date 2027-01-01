import { describe, expect, it, vi } from 'vitest'
import { notifyToast } from '@/components/shared/toast'
import { notifyStampGrant } from './grant-notification'
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn() }))
describe('押印結果の通知', () => {
  it('複数カードの内訳を全文で通知する', () => {
    notifyStampGrant(12, [{ ordinal: 1, count: 2, current: false }, { ordinal: 2, count: 10, current: true }])
    expect(notifyToast).toHaveBeenLastCalledWith('12 個 押しました。1枚目に2個、今の2枚目に10個。', { fullMessage: true })
  })
  it('今のカードだけの通知は通常表示にする', () => {
    notifyStampGrant(2, [{ ordinal: 1, count: 2, current: true }])
    expect(notifyToast).toHaveBeenLastCalledWith('2 個 押しました。', { fullMessage: false })
  })
})
