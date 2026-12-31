import {it,expect} from 'vitest'
import {getClosedAccountSettlement} from '@line-crm/db'
it('再開に必要な版と金額を返し、銀行の秘密情報を返さない',async()=>{
 const statements:Array<{sql:string;args:unknown[]}>=[]
 const db={prepare:(sql:string)=>({bind:(...args:unknown[])=>{
  statements.push({sql,args})
  return {
   first:async()=> sql.includes('FROM affiliate_payout_batches')
    ? {id:'b1',state:'created',line_count:1,payee_count:1,version:3,total_amount_minor:5000,account_number:'secret'}
    : {id:'s1',version:1,state:'closed',total_amount_minor:5000,line_count:1},
   all:async()=>({results:[]})
  }
 }})} as unknown as D1Database
 const data=await getClosedAccountSettlement(db,{tenantId:'tenant-1',lineAccountId:'shop',periodFrom:'2026-12-01',periodTo:'2026-12-31'})
 expect(data?.batch).toEqual({id:'b1',state:'created',lineCount:1,payeeCount:1,version:3,totalAmount:5000,csvPayeeCount:1,csvAmount:5000,receivedDeletedCount:0,receivedDeletedAmount:0,failedDeletedAmount:0})
 const query=statements.find(x=>x.sql.includes('FROM affiliate_payout_batches'))!
 expect(query.sql).toContain('version')
 expect(query.sql).toContain('total_amount_minor')
 expect(query.args).toEqual(['tenant-1','shop','s1'])
 expect(JSON.stringify(data)).not.toContain('secret')
})
