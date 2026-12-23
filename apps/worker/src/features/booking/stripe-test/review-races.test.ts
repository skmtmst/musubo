import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {reviewFixture} from './review-fixture.js';
let f:ReturnType<typeof reviewFixture>;
beforeEach(()=>{f=reviewFixture();});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();vi.restoreAllMocks();});
it.each(['setup','checkout'])('H2 同じ要求の秒またぎ並列を同じ保存値で受ける %s',async kind=>{
 f.raw.exec("UPDATE bookings SET status='confirmed'");if(kind==='checkout')f.payment();f.mock(()=>f.session(kind));
 const gates=new Map<string,{arrivals:number;barrier:Promise<void>;release:()=>void}>();
 const prepare=f.db.prepare.bind(f.db);
 vi.spyOn(f.db,'prepare').mockImplementation(sql=>{
  const statement=prepare(sql);
  if(!sql.includes('SELECT * FROM booking_stripe_test_operations'))return statement;
  return {...statement,bind:(...args:unknown[])=>{
   const bound=statement.bind(...args);
   return {...bound,first:async()=>{const row=await bound.first();
    if(args[1]===kind){
     const stage=sql.includes('request_key=?')?'request':'active';let gate=gates.get(stage);
     if(!gate){let release!:()=>void;const barrier=new Promise<void>(r=>{release=r;});gate={arrivals:0,barrier,release};gates.set(stage,gate);}
     if(gate.arrivals<2){gate.arrivals++;if(gate.arrivals===2)gate.release();await gate.barrier;}
    }return row;
   }};
  }} as D1PreparedStatement;
 });
 let tick=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>{tick+=1000;return tick;});
 const path=kind==='setup'?'/bookings/bk/setup':'/payments/p/checkout',body=kind==='setup'?{policyAccepted:true}:{expectedVersion:1};
 const responses=await Promise.all([f.call(path,body),f.call(path,body)]);
 expect(responses.map(r=>r.status)).toEqual([200,200]);expect(fetch).toHaveBeenCalledTimes(1);
 const saved=f.op(kind);expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_stripe_test_operations WHERE kind=?').get(kind)).toEqual({n:1});
 const data=await Promise.all(responses.map(r=>r.json()));expect(data.map(v=>(v as {data:{id:string}}).data.id)).toEqual([saved.id,saved.id]);
});
it.each([2520,8400,9000])('H3 入金合計を差し引き、残額がない請求は止める %s',async paid=>{
 f.payment('paid',paid);const r=await f.charge();
 if(paid>=8400){expect(r.status).toBe(409);expect(fetch).not.toHaveBeenCalled();}
 else{expect(r.status).toBe(200);expect(new URLSearchParams(String(vi.mocked(fetch).mock.calls[0][1]?.body)).get('amount')).toBe('5880');}
});
it('H3 pending入金があれば請求を始めない',async()=>{
 f.payment('pending',2520);expect((await f.charge()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it.each(['paid','pending'])('H3 読取りとロックの間で入金が変わると何も請求しない %s',async status=>{
 const batch=f.db.batch.bind(f.db);let inject=true;
 vi.spyOn(f.db,'batch').mockImplementation(async statements=>{if(inject){inject=false;f.payment(status,2520);}return batch(statements);});
 expect((await f.charge()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
 expect(f.raw.prepare("SELECT status,amount,source_operation_id FROM booking_charges WHERE id='c'").get()).toEqual({status:'pending',amount:8400,source_operation_id:null});
});
