import { storeSeatsForSlot } from '../booking-store-capacity/index.js';
import { resolveHotelDailyUnitPrice } from '@line-crm/shared';
import { HOTEL_UNASSIGNED_CAPACITY_GUARD_SQL, readHotelOmakaseSetting, resolveHotelBookingPriceQuote } from '@line-crm/db';
import { getAvailability, availabilityDateRange, getStoreCapacitySnapshot, getAccountTimeZone, tzDateStr, type GetAvailabilityParams } from '../../../services/availability.js';
import { assignBookingStaff } from '../booking-assignment/index.js';

export const hotelQuoteConflict = (reason: string, data: unknown = null) => ({
  error: 'quote_changed', reason,
  message: 'お部屋または料金が更新されました。最新の内容を確かめてから、もう一度申し込んでください。', data,
});

export async function hotelRealRooms(db: D1Database, accountId: string, menuId: string, omakaseStaffId: string) {
  return (await db.prepare(`SELECT s.id, s.display_name, sm.override_duration_minutes FROM staff s JOIN staff_menus sm
    ON sm.staff_id = s.id AND sm.menu_id = ? AND sm.is_offered = 1
    WHERE s.line_account_id = ? AND s.is_active = 1 AND s.deleted_at IS NULL AND s.id != ?
    ORDER BY s.sort_order, s.id`).bind(menuId, accountId, omakaseStaffId)
    .all<{ id: string; display_name: string; override_duration_minutes: number | null }>()).results;
}

export async function hotelCapacityAvailable(db: D1Database, input: {
  accountId: string; omakaseStaffId: string; staffId: string; menuId: string;
  start: string; end: string; excludeBookingId?: string | null; excludeWaitlistId?: string;
}) {
  return !!await db.prepare(`SELECT 1 AS ok WHERE 1 = 1 ${HOTEL_UNASSIGNED_CAPACITY_GUARD_SQL}`)
    .bind(JSON.stringify({ ...input, excludeBookingId: input.excludeBookingId ?? null })).first();
}

// 対象期間の占有とプラン別の部屋集合を一度読み、全候補を同じスナップショットで判定する。
async function loadHotelCapacity(db: D1Database, params: GetAvailabilityParams, virtualId: string) {
  const offers = (await db.prepare(`SELECT m.id, m.concurrent_capacity, s.id AS staff_id FROM menus m
    JOIN staff_menus sm ON sm.menu_id=m.id AND sm.is_offered=1
    JOIN staff s ON s.id=sm.staff_id AND s.line_account_id=m.line_account_id
    WHERE m.line_account_id=? AND m.is_active=1 AND m.deleted_at IS NULL
    AND s.is_active=1 AND s.deleted_at IS NULL AND s.id!=?`).bind(params.lineAccountId,virtualId)
    .all<{id:string;concurrent_capacity:number;staff_id:string}>()).results;
  const range=availabilityDateRange(await getAccountTimeZone(db,params.lineAccountId),params.from,params.to);
  const occupied = (await db.prepare(`SELECT staff_id,menu_id,starts_at,block_ends_at FROM booking_slot_allocations
    WHERE line_account_id=? AND starts_at < date(?,'+2 days') AND block_ends_at > date(?,'-1 day')
    AND julianday(starts_at)<julianday(?) AND julianday(block_ends_at)>julianday(?)
    AND (? IS NULL OR id!=?) AND (? IS NULL OR COALESCE(waitlist_id,'')!=?)`)
    .bind(params.lineAccountId,params.to,params.from,range.end.toISOString(),range.start.toISOString(),params.excludeBookingId??null,params.excludeBookingId??null,
      params.excludeWaitlistId??null,params.excludeWaitlistId??null)
    .all<{staff_id:string;menu_id:string;starts_at:string;block_ends_at:string}>()).results
    .map(b=>({...b,start:Date.parse(b.starts_at),end:Date.parse(b.block_ends_at)}));
  const menus = new Map<string,{rooms:Set<string>;capacity:number}>();
  for(const row of offers){const m=menus.get(row.id)??{rooms:new Set<string>(),capacity:Math.max(1,row.concurrent_capacity??1)};m.rooms.add(row.staff_id);menus.set(row.id,m);}
  const allows = (candidate:{staffId:string;menuId:string;start:number;end:number}, count=1) => {
    const requested=menus.get(candidate.menuId);
    if(!requested) return true;
    const overlapping=occupied.filter(b=>b.start<candidate.end&&candidate.start<b.end);
    const points=[candidate.start,...overlapping.map(b=>b.start).filter(t=>candidate.start<t&&t<candidate.end)];
    for(const point of points){
      const active=overlapping.filter(b=>b.start<=point&&point<b.end);
      for(const [menuId,menu] of menus){
        if(candidate.staffId===virtualId ? ![...requested.rooms].some(id=>menu.rooms.has(id)) : !menu.rooms.has(candidate.staffId)) continue;
        const contained=(id:string)=>{const source=menus.get(id);return !!source&&[...source.rooms].every(r=>menu.rooms.has(r));};
        const unassigned=active.filter(b=>b.staff_id===virtualId&&contained(b.menu_id)).length
          +(candidate.staffId===virtualId&&contained(candidate.menuId)?count:0);
        let free=0;
        for(const room of menu.rooms){
          if(active.some(b=>b.staff_id===room&&b.menu_id!==menuId)||(candidate.staffId===room&&candidate.menuId!==menuId))continue;
          free+=Math.max(0,menu.capacity-active.filter(b=>b.staff_id===room&&b.menu_id===menuId).length
            -(candidate.staffId===room&&candidate.menuId===menuId?count:0));
        }
        if(unassigned>free)return false;
      }
    }
    return true;
  };
  const unassignedCount = (menuId: string, start: number, end: number) => {
    const requested = menus.get(menuId);
    const rows = occupied.filter(b => b.staff_id === virtualId && b.start < end && start < b.end
      && requested && menus.get(b.menu_id) && [...menus.get(b.menu_id)!.rooms].every(r => requested.rooms.has(r)));
    return Math.max(0, ...[start, ...rows.map(b => b.start)].filter(t => start <= t && t < end)
      .map(t => rows.filter(b => b.start <= t && t < b.end).length));
  };
  const snapshot=await getStoreCapacitySnapshot(db,params.lineAccountId,
    range.start,range.end);
  const storeBookings=occupied.map(b=>({startMs:b.start,endMs:b.end}));
  return { allows, unassignedCount, bookings: occupied, storeRemaining:(start:number,end:number)=>storeSeatsForSlot(snapshot.windows,storeBookings,start,end).remaining };
}

// 客側だけを接続する。未登録店では元の関数へ同じ引数をそのまま渡す。
export async function hotelAvailability(db: D1Database, params: GetAvailabilityParams,
  setting: NonNullable<Awaited<ReturnType<typeof readHotelOmakaseSetting>>>, aggregateVirtual = true) {
  const rooms = await hotelRealRooms(db, params.lineAccountId, params.menuId, setting.omakaseStaffId);
  const virtualRequested = params.staffId === setting.omakaseStaffId && rooms.length > 0;
  const aggregate = virtualRequested;
  const capacity = await loadHotelCapacity(db, params, setting.omakaseStaffId);
  const switches=(await db.prepare(`SELECT scope_id FROM booking_calendar_switches
    WHERE line_account_id=? AND read_enabled=1`).bind(params.lineAccountId).all<{scope_id:string}>()).results;
  const enabled=switches.some(s=>s.scope_id==='') ? new Set(switches.map(s=>s.scope_id)) : new Set<string>();
  params = {...params, internalBookingRows: capacity.bookings, internalCalendarReadStaffIds:enabled,
    internalStaffDurationMinutes: new Map(rooms.filter(r => r.override_duration_minutes != null).map(r => [r.id, r.override_duration_minutes!]))};
  const result = await getAvailability(db, rooms.length > 0 ? { ...params, staffId: undefined } : params);
  const menu = await db.prepare('SELECT duration_minutes, buffer_after_minutes FROM menus WHERE id = ? AND line_account_id = ?')
    .bind(params.menuId, params.lineAccountId).first<{ duration_minutes: number; buffer_after_minutes: number }>();
  const capacityAvailable = capacity.allows;
  const realIds = new Set(rooms.map(r => r.id));
  const allPrices = (await db.prepare(`SELECT sm.staff_id, m.price_mode, m.base_price,
      sm.override_price, dr.target_date, dr.price AS daily_price FROM menus m
      JOIN staff_menus sm ON sm.menu_id = m.id AND sm.is_offered = 1
      LEFT JOIN booking_daily_rates dr ON dr.line_account_id = m.line_account_id AND dr.menu_id = m.id
        AND dr.staff_id = sm.staff_id AND dr.target_date BETWEEN ? AND ?
      WHERE m.id = ? AND m.line_account_id = ?`).bind(params.from, params.to, params.menuId, params.lineAccountId)
      .all<{staff_id:string;price_mode:'fixed'|'free'|'inquiry';base_price:number;override_price:number|null;target_date:string|null;daily_price:number|null}>()).results;
  for (const bucket of result.by_staff) {
    const dailyPrices: Record<string, number> = {};
    const allowedIndexes = new Set<number>();
    for (const [index, slot] of bucket.slots.entries()) {
      if (capacityAvailable({ staffId: bucket.staff_id, menuId: params.menuId,
        start: Date.parse(slot.startUtc), end: Date.parse(slot.endUtc) + (menu?.buffer_after_minutes ?? 0) * 60_000 })) allowedIndexes.add(index);
    }
    const prices = realIds.has(bucket.staff_id) ? allPrices.filter(p=>p.staff_id===bucket.staff_id) : [];
    const byDate = new Map(prices.map(p => [p.target_date, p.daily_price]));
    const retained = [];
    for (const [index, slot] of bucket.slots.entries()) {
      const allowed = allowedIndexes.has(index);
      if (allowed) retained.push(slot);
      else if (params.includeFullSlots) retained.push({ ...slot, remaining: 0, state: 'full' as const });
      if (prices[0] && dailyPrices[slot.date] === undefined) dailyPrices[slot.date] = resolveHotelDailyUnitPrice({
        priceMode: prices[0].price_mode, menuBasePrice: prices[0].base_price,
        staffOverridePrice: prices[0].override_price, dailyOverridePrice: byDate.get(slot.date) ?? null,
        isVirtualSlot: false,
      });
    }
    for (const date of new Set(bucket.slots.map(s => s.date))) {
      if (!retained.some(s => s.date === date && s.remaining > 0)) {
        bucket.unavailable_dates ??= {};
        bucket.unavailable_dates[date] = 'full';
      }
    }
    bucket.slots = retained;
    Object.assign(bucket, { daily_prices: dailyPrices });
  }
  // 部屋未定の占有は、実際に勤務・所要時間を満たす部屋の残数からも差し引く。
  const realRemaining = new Map<string, number>();
  for (const bucket of result.by_staff.filter(b => realIds.has(b.staff_id))) {
    for (const slot of bucket.slots) realRemaining.set(slot.startUtc, (realRemaining.get(slot.startUtc) ?? 0) + slot.remaining);
  }
  for (const bucket of result.by_staff.filter(b => realIds.has(b.staff_id))) {
    bucket.slots = bucket.slots.map(slot => {
      const count = capacity.unassignedCount(params.menuId, Date.parse(slot.startUtc), Date.parse(slot.endUtc) + (menu?.buffer_after_minutes ?? 0) * 60_000);
      return (realRemaining.get(slot.startUtc) ?? 0) <= count ? { ...slot, remaining: 0, state: 'full' as const } : slot;
    }).filter(slot => params.includeFullSlots || slot.remaining > 0);
  }
  if (aggregate) {
    const virtualBucket = result.by_staff.find(b => b.staff_id === setting.omakaseStaffId);
    const virtualSlots = new Map(virtualBucket?.slots.map(s => [Date.parse(s.startUtc), s]) ?? []);
    const slots = new Map<string, typeof result.by_staff[number]['slots'][number]>();
    for (const room of result.by_staff.filter(b => realIds.has(b.staff_id))) {
      for (const slot of room.slots) {
        const key = slot.startUtc;
        const previous = slots.get(key);
        if (!previous) slots.set(key, { ...slot });
        else {
          previous.remaining = (previous.remaining ?? 1) + (slot.remaining ?? 1);
          previous.capacity += slot.capacity;
          if (previous.remaining > 0) previous.state = 'available';
        }
      }
    }
    for (const slot of virtualBucket?.slots ?? []) {
      if (!slots.has(slot.startUtc)) slots.set(slot.startUtc, { ...slot, remaining: 0, state: 'full' });
    }
    result.by_staff = [{ staff_id: setting.omakaseStaffId, display_name: virtualBucket?.display_name ?? 'おまかせ',
      slots: [...slots.values()].map(slot => {
        const start = Date.parse(slot.startUtc), end = Date.parse(slot.endUtc) + (menu?.buffer_after_minutes ?? 0) * 60_000;
        let remaining = 0;
        while (remaining < Math.max(0, (realRemaining.get(slot.startUtc) ?? 0) - capacity.unassignedCount(params.menuId, start, end)) && capacityAvailable({ staffId: setting.omakaseStaffId, menuId: params.menuId, start, end }, remaining + 1)) remaining++;
        // 印なしの暦と待ちでは、実部屋に加えて仮枠自身の勤務・占有も守る。
        const virtualSlot = virtualSlots.get(start);
        remaining=Math.min(remaining,capacity.storeRemaining(start,end),aggregateVirtual ? Infinity : (virtualSlot?.remaining ?? 0));
        return { ...slot, remaining, state: remaining > 0 ? 'available' as const : 'full' as const };
      }).filter(slot => params.includeFullSlots || slot.remaining > 0).sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc)) }];
  }
  if (params.staffId && !aggregate) result.by_staff = result.by_staff.filter(b => b.staff_id === params.staffId);
  return result;
}

export async function hotelQuote(db: D1Database, input: {
  accountId: string; menuId: string; staffId?: string; startsAt: string;
  setting: NonNullable<Awaited<ReturnType<typeof readHotelOmakaseSetting>>>;
  addons: readonly { base_price: number; duration_minutes: number }[];
  routed?: boolean; allowedStaffIds?: string[]; expectedStaffId?: string; requiredTotalPrice?: number;
  availability: Omit<GetAvailabilityParams, 'lineAccountId' | 'menuId' | 'staffId' | 'from' | 'to'>;
}) {
  const { accountId, menuId, setting } = input;
  const date = tzDateStr(await getAccountTimeZone(db, accountId), new Date(input.startsAt));
  const rooms = await hotelRealRooms(db, accountId, menuId, setting.omakaseStaffId);
  const automatic = !input.staffId || input.staffId === setting.omakaseStaffId;
  let staffId = input.staffId || setting.omakaseStaffId;
  let requestedUnavailable = false;
  if (automatic && rooms.length > 0) {
    const availability = await hotelAvailability(db, { ...input.availability,
      lineAccountId: accountId, menuId, from: date, to: date,
      additionalDurationMinutes: input.addons.reduce((n, a) => n + a.duration_minutes, 0),
    }, setting);
    let candidates = rooms.filter(r => (!input.allowedStaffIds || input.allowedStaffIds.includes(r.id))
      && availability.by_staff.find(b => b.staff_id === r.id)?.slots.some(s => Date.parse(s.startUtc) === Date.parse(input.startsAt) && (s.remaining ?? 1) > 0));
    if(input.requiredTotalPrice !== undefined) {
      const matching=[];
      for(const room of candidates){
        const price=await resolveHotelBookingPriceQuote(db,{lineAccountId:accountId,menuId,staffId:room.id,
          startsAtIso:input.startsAt,nominated:false,addons:input.addons.map(a=>({price:a.base_price,duration_minutes:a.duration_minutes})),omakaseStaffId:setting.omakaseStaffId});
        if(price?.totalPrice===input.requiredTotalPrice)matching.push(room);
      }
      candidates=matching;
    }
    if (!candidates.length) return { quote: null, requestedUnavailable: true };
    if (input.expectedStaffId && candidates.some(r => r.id === input.expectedStaffId)) staffId = input.expectedStaffId;
    else {
      requestedUnavailable = !!input.expectedStaffId;
      const selected = await assignBookingStaff(db, accountId, input.startsAt,
        await getAccountTimeZone(db, accountId), candidates.map(r => r.id));
      if (!selected) return { quote: null, requestedUnavailable: true };
      staffId = selected;
    }
  }
  const q = await resolveHotelBookingPriceQuote(db, { lineAccountId: accountId, menuId, staffId,
    startsAtIso: input.startsAt, nominated: !automatic && !input.routed,
    addons: input.addons.map(a => ({ price: a.base_price, duration_minutes: a.duration_minutes })),
    omakaseStaffId: setting.omakaseStaffId, allowVirtualSlot: automatic && rooms.length === 0 });
  if (!q) return { quote: null, requestedUnavailable };
  const staff = await db.prepare('SELECT display_name FROM staff WHERE id = ? AND line_account_id = ?')
    .bind(staffId, accountId).first<{ display_name: string }>();
  return { quote: q, requestedUnavailable, data: { ...q.expectedQuotePayload,
    staff_display_name: staff?.display_name ?? '', nominated: !automatic && !input.routed,
    duration_minutes: q.durationMinutes, nomination_fee: q.totalPrice - q.unitPrice - input.addons.reduce((n,a)=>n+a.base_price,0),
    addon_total_price: input.addons.reduce((n,a)=>n+a.base_price,0) } };
}
