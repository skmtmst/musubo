import {expect,it,vi} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {purgeInvocationBudget} from './hq-media-invocation.js';

it.each([['free',20],['paid',400]] as const)('専用起動の%s枠は%d回を越えて問い合わせない',async(plan,maximum)=>{
  const t=createTestD1({foreignKeys:true});
  try{
    const budget=purgeInvocationBudget(t.db,plan);
    for(let i=0;i<maximum;i++)await budget.db.prepare('SELECT 1').first();
    await expect(budget.db.prepare('SELECT 1').first()).rejects.toThrow('HQ_MEDIA_INVOCATION_BUDGET');
    expect(budget.used).toBe(maximum);
  }finally{t.raw.close();}
});
it('batchはstatement数と分け、1回の問い合わせとして数える',async()=>{
  const t=createTestD1();
  try{
    const budget=purgeInvocationBudget(t.db,'free');
    await budget.db.batch([budget.db.prepare('SELECT 1'),budget.db.prepare('SELECT 2')]);
    expect(budget.used).toBe(1);expect(budget.statements).toBe(2);
  }finally{t.raw.close();}
});
