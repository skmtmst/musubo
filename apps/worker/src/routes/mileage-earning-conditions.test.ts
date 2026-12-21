import {it,expect,vi} from 'vitest'
import {getMileageEarningRulesV6} from '@line-crm/db'
it('獲得ルール一覧は複製に必要な条件を欠かさず返す',async()=>{
 const conditions={dailyCapActions:1,uniquePerSubject:true,uniquePerSubjectPerDay:true,ignoreMultiplier:true,beneficiary:'referrer'}
 const bind=vi.fn()
 const db={prepare:(sql:string)=>({bind:(...args:unknown[])=>{
  bind(sql,args)
  return {all:async()=>({results:[{id:'r1',conditions:JSON.stringify(conditions),draft_json:'{}',is_active:0}]}),first:async()=>({total:1})}
 }})} as unknown as D1Database
 const data=await getMileageEarningRulesV6(db,{lineAccountId:'shop',limit:20,offset:0})
 expect(data.items[0]).toMatchObject({id:'r1',conditions})
 expect(bind.mock.calls[0][0]).toContain('r.conditions')
 expect(bind.mock.calls[0][1]).toEqual(['shop','shop','shop','shop',20,0])
})
it('壊れた条件は未取得として返し、他のルールの一覧を壊さない',async()=>{
 const db={prepare:()=>({bind:()=>({all:async()=>({results:[{id:'broken',conditions:'{broken',draft_json:'{}'},{id:'valid',conditions:'{}',draft_json:'{}'}]}),first:async()=>({total:2})})})} as unknown as D1Database
 const data=await getMileageEarningRulesV6(db,{lineAccountId:'shop',limit:20,offset:0})
 expect(data.items.map(r=>r.conditions)).toEqual([null,{}])
})
