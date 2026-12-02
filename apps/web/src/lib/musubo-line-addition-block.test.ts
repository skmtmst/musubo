import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readLineAdditionBlock } from './musubo-line-addition-block'

const summary = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ api: { hqBilling: { summary } } }))

beforeEach(() => vi.resetAllMocks())

describe('LINEを追加できない理由', () => {
  it('利用終了の予約中は、契約枠より優先して表示する', async () => {
    summary.mockResolvedValue({ success: true, data: { newPricing: {
      terminationPhase: 'scheduled', activeLines: Array(10), quoteId: null,
    } } })
    await expect(readLineAdditionBlock()).resolves.toBe('termination')
    expect(summary).toHaveBeenCalledWith({ cache: 'no-store' })
  })

  it.each([[9, null, null], [10, null, 'individual_quote'], [10, 'accepted-quote', null]])(
    '通常契約の10個に達した時だけ見積もりを案内する（%s個／見積もり %s）',
    async (count, quoteId, reason) => {
      summary.mockResolvedValue({ success: true, data: { newPricing: { activeLines: Array(count as number), quoteId } } })
      await expect(readLineAdditionBlock()).resolves.toBe(reason)
    },
  )

  it('失敗の理由を判断できない場合は、契約状態を決めつけない', async () => {
    summary.mockRejectedValue(new Error('offline'))
    await expect(readLineAdditionBlock()).resolves.toBeNull()
  })
})
