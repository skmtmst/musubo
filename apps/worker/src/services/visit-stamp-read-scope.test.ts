import {expect,it} from 'vitest';
import {createSwitchFixture,switchSettings} from '../test-utils/visit-stamp-switch-fixture.js';
import {rawStampCard,latestStampCard} from './visit-stamp-definition-read.js';
import {stampReadScope} from './visit-stamp-read-scope.js';
import {withStampQueryBudget} from './visit-stamp-query-budget.js';
it('同時の読みをまとめ、会社の絞り込みと独立操作を分離し、欠落を保持しない',async()=>{
 const fx=await createSwitchFixture(),id=await fx.legacyCard('scope',switchSettings);
 const b=withStampQueryBudget(fx.f.db,100),db=stampReadScope(b.db);
 const [a,c]=await Promise.all([rawStampCard(db,id),rawStampCard(db,id)]);
 expect(a).toEqual(c);expect(b.budget.used).toBe(1);
 a.name='changed';expect((await rawStampCard(db,id)).name).not.toBe('changed');
 await expect(rawStampCard(db,id,'other')).rejects.toMatchObject({status:404});
 await expect(rawStampCard(db,id,'other')).rejects.toMatchObject({status:404});expect(b.budget.used).toBe(3);
 await rawStampCard(stampReadScope(b.db),id);expect(b.budget.used).toBe(4);
});
for(const mode of ['run','batch'] as const)it(`${mode}の後は停止と版の変更を読み直す`,async()=>{
 const fx=await createSwitchFixture(),id=await fx.legacyCard('scope',switchSettings),db=stampReadScope(fx.f.db);
 const before=await latestStampCard(db,id);
 const q=db.prepare('UPDATE visit_stamp_cards SET active=0,version=version+1 WHERE id=?').bind(id);
 if(mode==='run')await q.run();else await db.batch([q]);
 const after=await latestStampCard(db,id);expect(after.active).toBe(0);expect(after.version).toBe(before.version+1);
});
it('書込み中に始まった読みを、書込み後の読みへ持ち越さない',async()=>{
 const fx=await createSwitchFixture(),id=await fx.legacyCard('scope',switchSettings);
 let release:()=>void=()=>{};
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const source=new Proxy(fx.f.db,{get(target,key){
  if(key==='batch')return async(items:D1PreparedStatement[])=>{await wait;return target.batch(items);};
  const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
 }});
 const db=stampReadScope(source),before=await rawStampCard(db,id);
 const write=db.batch([db.prepare('UPDATE visit_stamp_cards SET version=version+1 WHERE id=?').bind(id)]);
 expect((await rawStampCard(db,id)).version).toBe(before.version);
 release();await write;expect((await rawStampCard(db,id)).version).toBe(before.version+1);
 fx.f.raw.close();
});
it('書込み直前にも破棄し、別接続の変更を失敗する書込み中にも読める',async()=>{
 const fx=await createSwitchFixture(),id=await fx.legacyCard('scope',switchSettings);
 let during=1;
 const source=new Proxy(fx.f.db,{get(target,key){
  if(key==='batch')return async()=>{during=(await rawStampCard(db,id)).active;throw new Error('failed write');};
  const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
 }});
 const db=stampReadScope(source);await rawStampCard(db,id);
 fx.f.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE id=?').run(id);
 await expect(db.batch([])).rejects.toThrow('failed write');expect(during).toBe(0);
 fx.f.raw.close();
});
