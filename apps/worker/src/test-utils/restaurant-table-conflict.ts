import { expect, it, vi } from 'vitest';
import type { SqliteD1 } from './d1-sqlite.js';
import * as restaurantDefinition from '../routes/restaurant-test-definition.js';

/** 予約変更の競合・空き照会・退店・結合卓を同じ実D1の器で確かめる。 */
export function registerRestaurantTableConflictTests(context: {
  testDb: () => SqliteD1;
  seedRestaurantFixture: () => void;
  request: (path: string, body?: unknown) => Response | Promise<Response>;
  requestWithMethod: (path: string, method: string, body?: unknown) => Response | Promise<Response>;
}) {
  const { seedRestaurantFixture, request, requestWithMethod } = context;
  it('R107: 重なる卓への変更は409にする', async () => {
    const testDb = context.testDb();
    seedRestaurantFixture();
    const store = testDb.raw.prepare("SELECT id FROM rt_stores WHERE code = 'GINZA'").get() as { id: string };
    testDb.raw.prepare(
      'INSERT INTO rt_tables (id, store_id, code, label, seat_type, min_capacity, max_capacity) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('table-fixed', store.id, 'T-09', '固定卓', 'table', 1, 8);
    const first = await request('/api/restaurant-test/inbound/reservations?account_id=account-1', {
      storeId: store.id, provider: 'restaurant_board', eventId: 'event-seat-a',
      reservation: {
        externalId: 'RB-SEAT-A', customerName: '先客 太郎', guestCount: 2,
        startsAt: '2026-10-20T10:00:00.000Z', endsAt: '2026-10-20T12:00:00.000Z',
        tableId: 'table-fixed',
      },
    });
    expect(first.status).toBe(201);
    const second = await request('/api/restaurant-test/inbound/reservations?account_id=account-1', {
      storeId: store.id, provider: 'restaurant_board', eventId: 'event-seat-b',
      reservation: {
        externalId: 'RB-SEAT-B', customerName: '見本 24', guestCount: 2,
        startsAt: '2026-10-20T10:00:00.000Z', endsAt: '2026-10-20T12:00:00.000Z',
      },
    });
    expect(second.status).toBe(201);
    const { data } = await (await request('/api/restaurant-test/snapshot?account_id=account-1')).json() as { data: { reservations: Array<{ id: string; external_id: string }> } };
    const target = data.reservations.find((item) => item.external_id === 'RB-SEAT-B');
    expect(target).toBeDefined();
    const conflict = await requestWithMethod(`/api/restaurant-test/reservations/${target!.id}?account_id=account-1`, 'PATCH', { tableId: 'table-fixed' });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'table_conflict', data: { tableId: 'table-fixed' } });
    const invalid = await requestWithMethod(`/api/restaurant-test/reservations/${target!.id}?account_id=account-1`, 'PATCH', { tableId: 'table-fixed', guestCount: 99 });
    expect(await invalid.json()).toMatchObject({ code: 'availability_conflict' });
    // 空き照会の後に重なりを検出する経路を、卓を変えない更新で確認する。
    const assigned = data.reservations.find(item => item.external_id === 'RB-SEAT-A')!;
    const overlap = vi.spyOn(restaurantDefinition, 'overlappingReservationExists').mockResolvedValueOnce(true);
    try {
      const unchangedSlot = await requestWithMethod(`/api/restaurant-test/reservations/${assigned.id}?account_id=account-1`, 'PATCH', { customerName: '変更後' });
      expect(unchangedSlot.status).toBe(409);
      expect(await unchangedSlot.json()).toMatchObject({ code: 'table_conflict', data: { tableId: 'table-fixed' } });
    } finally { overlap.mockRestore(); }
  });

  it('空き卓照会は変更中の予約だけを除外し、別店舗の予約を除外しない', async () => {
    const testDb = context.testDb();
    seedRestaurantFixture();
    const query = '/api/restaurant-test/availability?account_id=account-1&storeId=store-ginza&startsAt=2026-08-25T09:00:00.000Z&endsAt=2026-08-25T11:00:00.000Z&guestCount=2';
    expect(await (await request(query)).json()).toMatchObject({ data: { tables: [] } });
    const own = await request(query + '&excludeReservationId=reservation-ginza');
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ data: { tables: [expect.objectContaining({ id: 'table-ginza' })] } });
    // 保存側も自分の予約を重なりに数えない。
    const edited = await requestWithMethod('/api/restaurant-test/reservations/reservation-ginza?account_id=account-1', 'PATCH', { startsAt: '2026-08-25T09:00:00.000Z', endsAt: '2026-08-25T10:30:00.000Z' });
    expect(edited.status).toBe(200);
    for (const exclude of ['missing', 'reservation-ginza']) {
      const path = exclude === 'missing' ? query : query.replace('storeId=store-ginza', 'storeId=store-yokohama');
      expect((await request(path + '&excludeReservationId=' + exclude)).status).toBe(404);
    }
  });

  it('退店済みの前客がいる空き候補卓へ変更保存できる', async () => {
    const testDb = context.testDb();
    seedRestaurantFixture();
    const { setRestaurantAttendance } = await import('../services/restaurant-attendance.js');
    await setRestaurantAttendance(testDb.db,'reservation-ginza','store-ginza',{action:'visited',expectedVersion:1,requestId:'arrive-conflict'},'owner','担当');
    await setRestaurantAttendance(testDb.db,'reservation-ginza','store-ginza',{action:'depart',expectedVersion:2,requestId:'depart-conflict'},'owner','担当');
    testDb.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES('edit-after-depart','store-ginza','phone','後客',2,'2026-08-25T09:00:00.000Z','2026-08-25T11:00:00.000Z','confirmed')").run();
    const available = await request('/api/restaurant-test/availability?account_id=account-1&storeId=store-ginza&startsAt=2026-08-25T09:00:00.000Z&endsAt=2026-08-25T11:00:00.000Z&guestCount=2&excludeReservationId=edit-after-depart');
    expect(await available.json()).toMatchObject({data:{tables:[expect.objectContaining({id:'table-ginza'})]}});
    const saved = await requestWithMethod('/api/restaurant-test/reservations/edit-after-depart?account_id=account-1','PATCH',{tableId:'table-ginza'});
    expect(saved.status).toBe(200);
    expect(testDb.raw.prepare("SELECT table_id FROM rt_reservations WHERE id='edit-after-depart'").get()).toEqual({table_id:'table-ginza'});
  });

  it('空き卓の結合候補は、先頭の卓を選んでも構成する両卓を確保する', async () => {
    const testDb = context.testDb();
    seedRestaurantFixture();
    for (const id of ['group-a', 'group-b']) testDb.raw.prepare('INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity,join_group) VALUES(?,?,?,?,?,?,?,?)').run(id,'store-ginza',id,id,'table',1,2,'group');
    const query = '/api/restaurant-test/availability?account_id=account-1&storeId=store-ginza&startsAt=2026-08-25T09:00:00.000Z&endsAt=2026-08-25T11:00:00.000Z&guestCount=3&excludeReservationId=reservation-ginza';
    const response = await request(query);
    expect(await response.json()).toMatchObject({ data: { tables: expect.arrayContaining([expect.objectContaining({ id: 'group-a', tableIds: ['group-a','group-b'] })]) } });
    const edited = await requestWithMethod('/api/restaurant-test/reservations/reservation-ginza?account_id=account-1', 'PATCH', { tableId: 'group-a', guestCount: 3 });
    expect(edited.status).toBe(200);
    expect(testDb.raw.prepare('SELECT table_id FROM rt_reservation_table_links WHERE reservation_id=? ORDER BY table_id').all('reservation-ginza')).toEqual([{ table_id: 'group-a' }, { table_id: 'group-b' }]);
  });

}
