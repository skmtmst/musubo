import { resolveHotelDailyUnitPrice } from '@line-crm/shared';
import { HOTEL_UNASSIGNED_CAPACITY_GUARD_SQL, readHotelOmakaseSetting, resolveHotelBookingPriceQuote } from '@line-crm/db';
import { getAvailability, getAccountTimeZone, tzDateStr, type GetAvailabilityParams } from '../../../services/availability.js';
import { assignBookingStaff } from '../booking-assignment/index.js';

export const hotelQuoteConflict = (reason: string, data: unknown = null) => ({
  error: 'quote_changed', reason,
  message: 'お部屋または料金が更新されました。最新の内容を確かめてから、もう一度申し込んでください。', data,
});

export async function hotelRealRooms(db: D1Database, accountId: string, menuId: string, omakaseStaffId: string) {
  return (await db.prepare(`SELECT s.id, s.display_name FROM staff s JOIN staff_menus sm
    ON sm.staff_id = s.id AND sm.menu_id = ? AND sm.is_offered = 1
    WHERE s.line_account_id = ? AND s.is_active = 1 AND s.deleted_at IS NULL AND s.id != ?
    ORDER BY s.sort_order, s.id`).bind(menuId, accountId, omakaseStaffId)
    .all<{ id: string; display_name: string }>()).results;
}

export async function hotelCapacityAvailable(db: D1Database, input: {
  accountId: string; omakaseStaffId: string; staffId: string; menuId: string;
  start: string; end: string; excludeBookingId?: string | null;
}) {
  return !!await db.prepare(`SELECT 1 AS ok WHERE 1 = 1 ${HOTEL_UNASSIGNED_CAPACITY_GUARD_SQL}`)
    .bind(JSON.stringify({ ...input, excludeBookingId: input.excludeBookingId ?? null })).first();
}

// 客側だけを接続する。未登録店では元の関数へ同じ引数をそのまま渡す。
export async function hotelAvailability(db: D1Database, params: GetAvailabilityParams,
  setting: NonNullable<Awaited<ReturnType<typeof readHotelOmakaseSetting>>>) {
  const rooms = await hotelRealRooms(db, params.lineAccountId, params.menuId, setting.omakaseStaffId);
  const aggregate = params.staffId === setting.omakaseStaffId && rooms.length > 0;
  const result = await getAvailability(db, aggregate ? { ...params, staffId: undefined } : params);
  if (!params.staffId || aggregate) {
    for (const room of rooms) {
      const individual = await getAvailability(db, { ...params, staffId: room.id });
      const index = result.by_staff.findIndex(b => b.staff_id === room.id);
      if (index >= 0 && individual.by_staff[0]) result.by_staff[index] = individual.by_staff[0];
    }
  }
  const menu = await db.prepare('SELECT buffer_after_minutes FROM menus WHERE id = ? AND line_account_id = ?')
    .bind(params.menuId, params.lineAccountId).first<{ buffer_after_minutes: number }>();
  const realIds = new Set(rooms.map(r => r.id));
  for (const bucket of result.by_staff) {
    const dailyPrices: Record<string, number> = {};
    const contexts = bucket.slots.map(slot => ({ accountId: params.lineAccountId,
      omakaseStaffId: setting.omakaseStaffId, staffId: bucket.staff_id, menuId: params.menuId,
      start: slot.startUtc, end: new Date(Date.parse(slot.endUtc) + (menu?.buffer_after_minutes ?? 0) * 60_000).toISOString(),
      excludeBookingId: params.excludeBookingId ?? null,
    }));
    const allowedIndexes = new Set<number>();
    // 同じ定員条件を枠の配列へ適用し、月表示で枠ごとのD1往復を増やさない。
    const capacitySql = HOTEL_UNASSIGNED_CAPACITY_GUARD_SQL.replace('(SELECT ? AS j) raw', '(SELECT candidate.value AS j) raw');
    for (let offset = 0; offset < contexts.length; offset += 250) {
      const allowed = await db.prepare(`SELECT CAST(candidate.key AS INTEGER) AS position FROM json_each(?) candidate
        WHERE 1 = 1 ${capacitySql}`).bind(JSON.stringify(contexts.slice(offset, offset + 250))).all<{position:number}>();
      for (const row of allowed.results) allowedIndexes.add(offset + row.position);
    }
    const prices = realIds.has(bucket.staff_id) ? (await db.prepare(`SELECT m.price_mode, m.base_price,
      sm.override_price, dr.target_date, dr.price AS daily_price FROM menus m
      JOIN staff_menus sm ON sm.menu_id = m.id AND sm.staff_id = ? AND sm.is_offered = 1
      LEFT JOIN booking_daily_rates dr ON dr.line_account_id = m.line_account_id AND dr.menu_id = m.id
        AND dr.staff_id = sm.staff_id AND dr.target_date BETWEEN ? AND ?
      WHERE m.id = ? AND m.line_account_id = ?`).bind(bucket.staff_id, params.from, params.to, params.menuId, params.lineAccountId)
      .all<{price_mode:'fixed'|'free'|'inquiry';base_price:number;override_price:number|null;target_date:string|null;daily_price:number|null}>()).results : [];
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
  if (aggregate) {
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
    const virtual = await db.prepare('SELECT display_name FROM staff WHERE id = ? AND line_account_id = ?')
      .bind(setting.omakaseStaffId, params.lineAccountId).first<{ display_name: string }>();
    result.by_staff = [{ staff_id: setting.omakaseStaffId, display_name: virtual?.display_name ?? 'おまかせ',
      slots: [...slots.values()].sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc)) }];
  }
  return result;
}

export async function hotelQuote(db: D1Database, input: {
  accountId: string; menuId: string; staffId?: string; startsAt: string;
  setting: NonNullable<Awaited<ReturnType<typeof readHotelOmakaseSetting>>>;
  addons: readonly { base_price: number; duration_minutes: number }[];
  routed?: boolean; allowedStaffIds?: string[]; expectedStaffId?: string;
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
    const candidates = rooms.filter(r => (!input.allowedStaffIds || input.allowedStaffIds.includes(r.id))
      && availability.by_staff.find(b => b.staff_id === r.id)?.slots.some(s => Date.parse(s.startUtc) === Date.parse(input.startsAt) && (s.remaining ?? 1) > 0));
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
