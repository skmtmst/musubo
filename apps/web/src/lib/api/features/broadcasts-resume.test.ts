import {beforeEach,expect,it,vi} from 'vitest'
import {fetchApi} from '../transport/request'
import {broadcastsMethods} from './broadcasts'
vi.mock('../transport/request',()=>({fetchApi:vi.fn(async()=>({success:true}))}))
beforeEach(()=>vi.clearAllMocks())
it('通常の再開は従来の要求を送る',async()=>{
 await broadcastsMethods.broadcasts.resume('campaign',3)
 expect(fetchApi).toHaveBeenCalledWith('/api/broadcasts/campaign/resume',{method:'POST',body:JSON.stringify({expectedVersion:3})})
})
it('条件を修復する再開はタグと版を同じ要求で送る',async()=>{
 await broadcastsMethods.broadcasts.resume('campaign',3,{targetTagId:'replacement'})
 expect(fetchApi).toHaveBeenCalledWith('/api/broadcasts/campaign/resume',{method:'POST',body:JSON.stringify({expectedVersion:3,targetTagId:'replacement'})})
})
