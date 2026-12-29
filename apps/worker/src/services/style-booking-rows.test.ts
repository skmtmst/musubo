import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { styleRows as reference } from '../test-utils/style-booking-rows-reference.js';
import { styleRows } from './style-booking-rows.js';
import { instant } from './style-analytics-core.js';

function fixture(people: number, count: number, seed = 71) {
  const f = createTestD1({ attach: true });
  const schema = readFileSync(new URL('../../../../packages/db/bootstrap.sql', import.meta.url), 'utf8');
  const tables = ['rt_organizations', 'rt_stores', 'rt_reservations', 'rt_reservation_table_links', 'rt_reservation_departures', 'rt_reservation_confirmations', 'rt_menu_items', 'friends'];
  for (const table of tables) f.raw.exec(schema.match(new RegExp('CREATE TABLE "?'+table+'"? \\(.*?\n\\);', 's'))![0]);
  for (const sql of schema.matchAll(/CREATE (?:UNIQUE )?INDEX [^;]+;/g)) {
    if (tables.some(t => new RegExp(' ON '+t+'\\s*\\(').test(sql[0]))) f.raw.exec(sql[0]);
  }
  let state = seed;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  f.raw.exec("INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','test'); INSERT INTO rt_stores(id,organization_id,line_account_id,name,code) VALUES('s1','org','a','one','1'),('s2','org','c','two','2'),('foreign','org','b','other','3');");
  const friend = f.raw.prepare('INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES(?,?,?,?)');
  const reservation = f.raw.prepare('INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,line_uid,guest_count,starts_at,ends_at,status,customer_version,created_at,table_id,hold_expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const link = f.raw.prepare('INSERT INTO rt_reservation_table_links(reservation_id,table_id) VALUES(?,?)');
  const departure = f.raw.prepare('INSERT INTO rt_reservation_departures(id,reservation_id,store_id,request_id,occurred_at,undone_at,checkout_amount) VALUES(?,?,?,?,?,?,?)');
  const confirmation = f.raw.prepare('INSERT INTO rt_reservation_confirmations(request_id,reservation_id,reservation_version,friend_id,response,requested_at,expires_at) VALUES(?,?,?,?,?,?,?)');
  f.raw.transaction(() => {
    for (let i = 0; i < people; i++) friend.run('f'+i, 'u'+i, i % 13 === 0 ? 'b' : 'a', 'guest'+i);
    for (let i = 0; i < count; i++) {
      const person = Math.floor(random() * people), id = 'r'+i;
      const day = Math.floor(random()*730);
      const at = Date.UTC(2025, 0, 1) + day*86400000 + Math.floor(random()*24)*3600000;
      const format = (ms: number) => i%3===0 ? new Date(ms).toISOString() : new Date(ms+9*3600000).toISOString().replace('Z', i%3===1 ? '+09:00' : '');
      const store = i%17===0 ? 'foreign' : 's1';
      const status = ['confirmed','visited','seated','cancelled','no_show','pending'][Math.floor(random()*6)];
      reservation.run(id,store,'phone','guest'+person,i%7===0?null:'090'+String(person).padStart(8,'0'),i%4===0?'u'+person:null,2,format(at),format(at+(i%19===0?3*86400000:7200000)),status,i%5===0?2:1,'2025-01-01 15:00:00',i%4===0?'direct':null,i%11===0?'2028-01-01T00:00:00Z':null);
      link.run(id,'z'); link.run(id,'a');
      if(i%3===0) {
        departure.run('d'+i,id,store,'d'+i,'2026-01-01T03:00:00Z',null,i%9===0?null:5000);
        departure.run('undo'+i,id,store,'undo'+i,'2026-01-01T04:00:00Z','2026-01-01T05:00:00Z',999);
      }
      if(i%2===0) {
        confirmation.run('c'+i,id,1,'f'+person,'going','2025-01-01T00:00:00Z','2028-01-01T00:00:00Z');
        confirmation.run('new'+i,id,1,'f'+person,i%8===0?null:'change_requested','2025-01-02T00:00:00Z','2028-01-01T00:00:00Z');
      }
    }
  })();
  return f;
}

it.each([71, 93, 177])('乱数履歴でも全列・順序・null・店舗と本人の境界を保つ seed=%i', async seed => {
  const f = fixture(50, 600, seed);
  try {
    expect(await styleRows(f.db,'a','restaurant',['restaurant'])).toEqual(await reference(f.db,'a','restaurant',['restaurant']));
    expect(await styleRows(f.db,'b','restaurant',['restaurant'])).toEqual(await reference(f.db,'b','restaurant',['restaurant']));
  } finally { f.raw.close(); }
});

it('返事の旧版と同時刻の選ばれ方を確認する', async () => {
  const f = fixture(2, 4);
  try {
    f.raw.exec("UPDATE rt_reservation_confirmations SET requested_at='2025-01-01T00:00:00Z' WHERE reservation_id='r2'");
    const old = await reference(f.db,'a','restaurant',['restaurant']);
    const actual = await styleRows(f.db,'a','restaurant',['restaurant']);
    process.stdout.write(JSON.stringify({tieReference:old.find(r=>r.id==='r2')?.confirmedResponse,tieCurrent:actual.find(r=>r.id==='r2')?.confirmedResponse})+'\n');
    // 同時刻の選択を製品契約として固定しない。
    expect(actual.filter(r=>r.id!=='r2')).toEqual(old.filter(r=>r.id!=='r2'));
  } finally { f.raw.close(); }
});

it('期間の粗い読み取りでも日本時間の境界と長期予約を落とさない', async () => {
  const f = fixture(50,600);
  try {
    for (const [id,start,end] of [
      ['r1','2025-12-31T14:59:59Z','2025-12-31T15:00:00Z'],
      ['r2','2026-01-01T00:00:00+09:00','2026-01-01T01:00:00+09:00'],
      ['r3','2026-01-01 00:00:00','2026-01-01 01:00:00'],
      ['r4','2026-01-01T15:00:00Z','2026-01-01T16:00:00Z'],
      ['r5','2025-10-01T00:00:00Z','2026-02-01T00:00:00Z'],
      ['r6','2026-01-02T09:30:00+14:00','2026-01-02T11:30:00+14:00'],
    ]) f.raw.prepare('UPDATE rt_reservations SET starts_at=?,ends_at=?,customer_version=customer_version+1 WHERE id=?').run(start,end,id);
    for (const window of [
      {from:'2025-12-31T15:00:00Z',to:'2026-01-01T15:00:00Z'},
      {from:'2026-01-01T19:00:00Z',to:'2026-01-01T20:00:00Z'},
      {from:'2025-12-31T15:00:00Z',to:'2026-01-31T15:00:00Z'},
    ]) {
    const overlaps = (rows: Awaited<ReturnType<typeof styleRows>>) => rows.filter(r=>instant(r.startsAt)<instant(window.to)&&instant(r.endsAt)>instant(window.from));
    expect(overlaps(await styleRows(f.db,'a','restaurant',['restaurant'],window))).toEqual(overlaps(await reference(f.db,'a','restaurant',['restaurant'])));
    }
  } finally { f.raw.close(); }
});

it('電話の表記違い・同じ番号の別人・空と未登録の照合値を保つ', async () => {
  const f = fixture(50,30);
  try {
    const update = f.raw.prepare('UPDATE rt_reservations SET customer_phone=?,line_uid=NULL,customer_name=? WHERE id=?');
    update.run('090-1234-5678','one','r1');
    update.run('09012345678','another','r2');
    update.run('','empty','r3');
    update.run(null,'missing','r4');
    const digest = vi.spyOn(crypto.subtle,'digest');
    const actual = await styleRows(f.db,'a','restaurant',['restaurant']);
    const calls = digest.mock.calls.length;
    digest.mockRestore();
    expect(actual).toEqual(await reference(f.db,'a','restaurant',['restaurant']));
    expect(actual.find(r=>r.id==='r1')!.personKey).toBe(actual.find(r=>r.id==='r2')!.personKey);
    expect(calls).toBeLessThan(actual.filter(r=>r.personKey.startsWith('phone-hash:')&&r.personKey!=='phone-hash:empty').length);
  } finally { f.raw.close(); }
});

it('返事の版で絞る故障を入れると新旧一致の検査が赤になる', async () => {
  const f = fixture(50,600);
  try {
    const expected = await reference(f.db,'a','restaurant',['restaurant']);
    const faulty = new Proxy(f.db, {get(target,key) {
      if(key==='prepare') return (sql:string) => target.prepare(sql.includes('MAX(c.requested_at)')
        ? sql.replace('WHERE s.line_account_id=?','WHERE c.reservation_version=r.customer_version AND s.line_account_id=?') : sql);
      return Reflect.get(target,key,target);
    }});
    const actual = await styleRows(faulty,'a','restaurant',['restaurant']);
    expect(() => expect(actual).toEqual(expected)).toThrow();
  } finally { f.raw.close(); }
});

it.runIf(process.env.RESTAURANT_ROWS_BENCHMARK === '1')('人工5万人・10万予約の同じ入力で測る', async () => {
  const f = fixture(50_000,100_000);
  try {
    const run = async (name: string, load: typeof styleRows) => {
      const digest = vi.spyOn(crypto.subtle,'digest');
      const start = performance.now();
      const rows = await load(f.db,'a','restaurant',['restaurant']);
      const ms = performance.now()-start;
      process.stdout.write(JSON.stringify({name,ms,returned:rows.length,digests:digest.mock.calls.length,rowsRead:null})+'\n');
      digest.mockRestore();
      return rows;
    };
    const expected = await run('reference',reference);
    const actual = await run('current',styleRows);
    expect(actual).toEqual(expected);
    await run('reference-repeat',reference);
    await run('current-repeat',styleRows);
    await run('reference-third',reference);
    await run('current-third',styleRows);
    const window = {from:'2025-12-31T15:00:00Z',to:'2026-01-01T15:00:00Z'};
    const start = performance.now();
    const plans: string[] = [];
    let sqlRows = 0;
    const measured = new Proxy(f.db,{get(target,key) {
      if(key==='prepare') return (sql:string) => {
        plans.push(...(f.raw.prepare('EXPLAIN QUERY PLAN '+sql).all('a','2026-01-03','2025-12-30') as {detail:string}[]).map(r=>r.detail));
        return target.prepare(sql);
      };
      if(key==='batch') return async (statements:D1PreparedStatement[]) => {
        const results=await target.batch(statements);
        sqlRows=results.reduce((sum,result)=>sum+result.results.length,0);
        return results;
      };
      return Reflect.get(target,key,target);
    }});
    const candidates = await styleRows(measured,'a','restaurant',['restaurant'],window);
    const ms = performance.now()-start;
    const overlaps = (rows: typeof actual) => rows.filter(r=>instant(r.startsAt)<instant(window.to)&&instant(r.endsAt)>instant(window.from));
    expect(overlaps(candidates)).toEqual(overlaps(expected));
    process.stdout.write(JSON.stringify({name:'schedule',ms,candidates:candidates.length,returned:overlaps(candidates).length,sqlRows,rowsRead:null,plans})+'\n');
  } finally { f.raw.close(); }
},60_000);
