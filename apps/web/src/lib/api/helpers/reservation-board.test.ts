import {afterEach,expect,it,vi} from 'vitest'
import {allBoardPages,reservationBoardApi} from './reservation-board'
import {fetchApi} from '../../api'
vi.mock('../../api',()=>({fetchApi:vi.fn()}))
afterEach(()=>vi.restoreAllMocks())
it('印刷は全ページを読み、別店舗の予約を混ぜない',async()=>{
 const page=vi.spyOn(reservationBoardApi,'page').mockResolvedValueOnce({success:true,data:{entries:[{id:'1',scopeId:'s'},{id:'other',scopeId:'other'}],total:3}} as never).mockResolvedValueOnce({success:true,data:{entries:[{id:'3',scopeId:'s'}],total:3}} as never)
 expect((await allBoardPages('seats','a','from','to','s')).map(e=>e.id)).toEqual(['1','3']);expect(page).toHaveBeenNthCalledWith(2,'seats','a','from','to',2,'s')
})
it('件数が残るのに空のページが返ったら、途中の印刷を止める',async()=>{
 vi.spyOn(reservationBoardApi,'page').mockResolvedValue({success:true,data:{entries:[],total:3}} as never);await expect(allBoardPages('seats','a','from','to')).rejects.toThrow('途中で止まりました')
})

it('飲食の予約盤は既存の検索・状態・ページ指定名を使い、2ページ目を読める', async () => {
 await reservationBoardApi.page('seats','a','2026-10-01T00:00:00Z','2026-11-01T00:00:00Z',500,'s',{search:'090-0000',status:'confirmed'})
 const url=new URL(vi.mocked(fetchApi).mock.calls.at(-1)![0] as string,'http://localhost')
 expect(url.searchParams.get('q')).toBe('090-0000')
 expect(url.searchParams.get('reservationStatus')).toBe('confirmed')
 expect(url.searchParams.get('reservationLimit')).toBe('500')
 expect(url.searchParams.get('reservationOffset')).toBe('500')
 expect(url.searchParams.get('storeId')).toBe('s')
})
it('人の予約盤の既存ページ指定は維持する', async () => {
 await reservationBoardApi.page('people','a','from','to',500)
 const url=new URL(vi.mocked(fetchApi).mock.calls.at(-1)![0] as string,'http://localhost')
 expect(url.pathname).toBe('/api/booking/admin/board')
 expect(url.searchParams.get('limit')).toBe('500')
 expect(url.searchParams.get('offset')).toBe('500')
 expect(url.searchParams.has('reservationOffset')).toBe(false)
})
it('飲食の実際のページ指定で末尾まで読み、検索と状態を各ページへ渡す', async () => {
 vi.mocked(fetchApi).mockImplementation(async (path) => {
  const url=new URL(path,'http://localhost')
  const offset=Number(url.searchParams.get('reservationOffset')??0)
  return {success:true,data:{entries:(offset===0?['1','2']:['3']).map(id=>({id,scopeId:'s'})),total:3}} as never
 })
 const result=await allBoardPages('seats','a','from','to','s',{search:'090-0000',status:'confirmed'})
 expect(result.map(row=>row.id)).toEqual(['1','2','3'])
 const urls=vi.mocked(fetchApi).mock.calls.slice(-2).map(call=>new URL(call[0] as string,'http://localhost'))
 expect(urls.map(url=>url.searchParams.get('reservationOffset'))).toEqual(['0','2'])
 for(const url of urls){expect(url.searchParams.get('q')).toBe('090-0000');expect(url.searchParams.get('reservationStatus')).toBe('confirmed')}
})
