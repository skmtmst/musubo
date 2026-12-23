import { afterEach, beforeEach, expect, it } from 'vitest';
import { restaurantRequestD1 } from './restaurant-request-d1.js';
import { createTestD1,type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { countD1Calls } from '../test-utils/d1-call-counter.js';
let fixture:SqliteD1;
beforeEach(()=>{fixture=createTestD1();fixture.raw.exec('CREATE TABLE speed_scope(id TEXT PRIMARY KEY,value TEXT); INSERT INTO speed_scope VALUES (\'a\',\'old\'),(\'b\',\'other\')');});
afterEach(()=>fixture.raw.close());
it('batches independent reads once, separates bound scopes and returns independent objects',async()=>{
 const calls=countD1Calls(fixture.db),db=restaurantRequestD1(calls.db);
 const query='SELECT * FROM speed_scope WHERE id=?';
 const [a,b]=await Promise.all([db.prepare(query).bind('a').first<{id:string;value:string}>(),db.prepare(query).bind('b').first()]);
 expect(a?.value).toBe('old');expect(b).toMatchObject({value:'other'});expect(calls.count).toBe(1);
 a!.value='mutated';expect(await db.prepare(query).bind('a').first('value')).toBe('old');expect(calls.count).toBe(1);
});
it('invalidates snapshots for writes and transaction batches, and checks guards against the real database',async()=>{
 const db=restaurantRequestD1(fixture.db),sql="SELECT value FROM speed_scope WHERE id='a'";
 expect(await db.prepare(sql).first('value')).toBe('old');
 await db.prepare("UPDATE speed_scope SET value='new' WHERE id='a'").run();
 expect(await db.prepare(sql).first('value')).toBe('new');
 await db.batch([db.prepare("UPDATE speed_scope SET value='batch' WHERE id='a'")]);
 expect(await db.prepare(sql).first('value')).toBe('batch');
 fixture.raw.exec("UPDATE speed_scope SET value='concurrent' WHERE id='a'");
 await expect(db.batch([db.prepare("SELECT json(CASE WHEN (SELECT value FROM speed_scope WHERE id='a')='batch' THEN '{}' ELSE 'stale' END)"),db.prepare("UPDATE speed_scope SET value='unsafe' WHERE id='a'")])).rejects.toThrow();
 expect(fixture.raw.prepare(sql).get()).toEqual({value:'concurrent'});
 // The next HTTP request gets a fresh cache even without any local write.
 expect(await restaurantRequestD1(fixture.db).prepare(sql).first('value')).toBe('concurrent');
});
it('propagates read errors to all waiting callers without poisoning a later request',async()=>{
 const db=restaurantRequestD1(fixture.db);
 const result=await Promise.allSettled([db.prepare('SELECT * FROM missing_table').all(),db.prepare('SELECT * FROM speed_scope').all()]);
 expect(result.map(row=>row.status)).toEqual(['rejected','rejected']);
 expect((await db.prepare('SELECT * FROM speed_scope').all()).results).toHaveLength(2);
});
