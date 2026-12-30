import { beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ current: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { affiliates: { settlementCurrent: f.current } } }))
import { payoutPreparationFailure } from './payout-preparation'
import { ApiError } from '@/lib/api/transport/errors'
const period = { periodFrom:'2026-08-01',periodTo:'2026-08-31',settlementId:'aug' }
beforeEach(() => { vi.resetAllMocks() })
it('口座未登録は本人の名前と次の行動を案内し、振込なしの人は含めない', async()=> {
 f.current.mockResolvedValue({success:true,data:{affiliates:[{affiliateName:'田中 花子',bankProfileRegistered:false,transferRequired:true},{affiliateName:'0円の人',bankProfileRegistered:false,transferRequired:false}]}})
 const result=await payoutPreparationFailure(new ApiError(409,'未登録','PAYOUT_BANK_MISSING'),'shop',period)
 expect(result).toMatchObject({kind:'error',message:expect.stringContaining('田中 花子')})
 expect(result).toMatchObject({message:expect.stringContaining('本人に振込先を登録してもらって')})
 expect(JSON.stringify(result)).not.toContain('0円の人')
 expect(f.current).toHaveBeenCalledWith('shop',period)
})
it('金額不一致は作らず、運営への問い合わせを案内する', async()=> {
 expect(await payoutPreparationFailure(new ApiError(409,'金額が合いません','PAYOUT_AMOUNT_MISMATCH'),'shop',period)).toMatchObject({kind:'error',message:expect.stringContaining('運営へお問い合わせ')})
 expect(f.current).not.toHaveBeenCalled()
})
it('作成済みは既存データへ案内し、通信断は読み直して同じ準備を回復する', async()=> {
 const batch={id:'batch',state:'created',version:1,lineCount:1,totalAmount:1000,payeeCount:1}
 expect(await payoutPreparationFailure(new ApiError(409,'すでにあります','PAYOUT_BATCH_ALREADY_EXISTS',{batch}),'shop',period)).toEqual({kind:'existing',batch})
 f.current.mockResolvedValue({success:true,data:{batch}})
 expect(await payoutPreparationFailure(new TypeError('Failed to fetch'),'shop',period)).toEqual({kind:'recovered',batch})
})
