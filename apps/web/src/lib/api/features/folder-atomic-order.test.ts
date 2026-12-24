import {expect,it,vi} from 'vitest';
vi.mock('../transport/request',()=>({fetchApi:vi.fn(async()=>({success:true,data:{swapped:['one','two']}}))}));
import {fetchApi} from '../transport/request';
import {attributesMethods} from './attributes';
it('タグ分類も共通口へ1回だけ送り、版とアカウントを渡す',async()=>{
 vi.mocked(fetchApi).mockClear();
 await attributesMethods.tagGroups.swapOrder('one/two','other','account',3,4);
 expect(fetchApi).toHaveBeenCalledExactlyOnceWith('/api/folders/one%2Ftwo/swap-order',{method:'POST',body:JSON.stringify({withId:'other',accountId:'account',expectedRevision:3,withExpectedRevision:4})});
 expect(attributesMethods.tagGroups.swapOrder).toBe(attributesMethods.folders.swapOrder);
});
it('失敗は握り潰さず画面へ渡し、再試行や2本目の更新をしない',async()=>{
 vi.mocked(fetchApi).mockClear();const failure=Object.assign(new Error('conflict'),{status:409,code:'VERSION_CONFLICT'});vi.mocked(fetchApi).mockRejectedValueOnce(failure);
 await expect(attributesMethods.tagGroups.swapOrder('one','other')).rejects.toBe(failure);
 expect(fetchApi).toHaveBeenCalledTimes(1);
});
