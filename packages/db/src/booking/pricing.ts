import { calculateHotelBookingTotalPrice, resolveHotelDailyUnitPrice } from '@line-crm/shared';

export async function isActiveHotelAccount(db: D1Database, lineAccountId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 AS active FROM account_styles
    WHERE line_account_id = ? AND style = 'hotel'
      AND selection_mode = 'configured' AND selected_at IS NOT NULL`).bind(lineAccountId).first();
  return row !== null;
}

interface HotelQuoteInput {
  lineAccountId: string;
  menuId: string;
  staffId: string;
  startsAtIso: string;
  nominated: boolean;
  addons: readonly { price: number; duration_minutes: number }[];
  omakaseStaffId: string;
  allowVirtualSlot?: boolean;
}

export async function resolveHotelBookingPriceQuote(db: D1Database, input: HotelQuoteInput) {
  if (typeof input.omakaseStaffId !== 'string' || !input.omakaseStaffId.trim()) {
    throw new TypeError('omakaseStaffId is required; use __none__ when no virtual slot exists');
  }
  const virtual = !!input.omakaseStaffId && input.omakaseStaffId !== '__none__'
    && input.staffId === input.omakaseStaffId;
  if (virtual && !input.allowVirtualSlot) return null;
  const settings = await db.prepare(`SELECT timezone, COALESCE(version, 0) AS version
    FROM booking_settings WHERE line_account_id = ?`).bind(input.lineAccountId)
    .first<{ timezone: string | null; version: number }>();
  let timezone = settings?.timezone?.trim() || 'Asia/Tokyo';
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(); }
  catch { timezone = 'Asia/Tokyo'; }
  const start = new Date(input.startsAtIso);
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(start);
  const part = (name: string) => parts.find((p) => p.type === name)?.value;
  const targetDate = `${part('year')}-${part('month')}-${part('day')}`;
  const row = await db.prepare(`SELECT m.price_mode, m.base_price, m.duration_minutes,
      sm.override_price, sm.override_duration_minutes, s.nomination_fee, dr.price AS daily_price
    FROM menus m
    JOIN account_styles a ON a.line_account_id = m.line_account_id
      AND a.style = 'hotel' AND a.selection_mode = 'configured' AND a.selected_at IS NOT NULL
    JOIN staff s ON s.id = ? AND s.line_account_id = m.line_account_id
      AND s.is_active = 1 AND s.deleted_at IS NULL
    JOIN staff_menus sm ON sm.staff_id = s.id AND sm.menu_id = m.id AND sm.is_offered = 1
    LEFT JOIN booking_daily_rates dr ON dr.line_account_id = m.line_account_id
      AND dr.menu_id = m.id AND dr.staff_id = s.id AND dr.target_date = ?
    WHERE m.id = ? AND m.line_account_id = ? AND m.is_active = 1 AND m.deleted_at IS NULL`)
    .bind(input.staffId, targetDate, input.menuId, input.lineAccountId).first<{
      price_mode: 'fixed' | 'free' | 'inquiry'; base_price: number; duration_minutes: number;
      override_price: number | null; override_duration_minutes: number | null;
      nomination_fee: number; daily_price: number | null;
    }>();
  if (!row) return null;
  const unitPrice = resolveHotelDailyUnitPrice({
    priceMode: row.price_mode, menuBasePrice: row.base_price, staffOverridePrice: row.override_price,
    dailyOverridePrice: row.daily_price, isVirtualSlot: virtual,
  });
  const nominationFee = input.nominated && !virtual ? row.nomination_fee : 0;
  const totalPrice = calculateHotelBookingTotalPrice({
    unitPrice, nominated: input.nominated, isVirtualOmakase: virtual,
    nominationFee, addonPrices: input.addons.map((a) => a.price),
  });
  const durationMinutes = (row.override_duration_minutes ?? row.duration_minutes)
    + input.addons.reduce((sum, addon) => sum + addon.duration_minutes, 0);
  const endsAt = new Date(start.getTime() + durationMinutes * 60_000).toISOString();
  const expectedQuotePayload = {
    staff_id: input.staffId, price_mode: row.price_mode, unit_price: unitPrice,
    total_price: totalPrice, target_date: targetDate, ends_at: endsAt,
  };
  const menuSnapshotJson = JSON.stringify({ pricing_breakdown: {
    unit_price: unitPrice, nomination_fee: nominationFee,
    addon_price: input.addons.reduce((sum, addon) => sum + addon.price, 0),
    total_price: totalPrice, target_date: targetDate,
  } });
  return { unitPrice, totalPrice, durationMinutes, endsAt, targetDate,
    settingsVersion: settings?.version ?? 0, expectedQuotePayload, menuSnapshotJson };
}

export async function readHotelOmakaseSetting(db: D1Database, lineAccountId: string) {
  if (!await isActiveHotelAccount(db, lineAccountId)) return null;
  const row = await db.prepare(`SELECT ast.value AS id,
      (SELECT value FROM account_settings WHERE line_account_id = ast.line_account_id
        AND key = 'hotel_omakase_enabled') AS enabled,
      s.is_active, s.deleted_at, s.is_designation_optional
    FROM account_settings ast LEFT JOIN staff s ON s.id = ast.value AND s.line_account_id = ast.line_account_id
    WHERE ast.line_account_id = ? AND ast.key = 'hotel_omakase_staff_id'`).bind(lineAccountId)
    .first<{ id: string; enabled: string | null; is_active: number | null; deleted_at: string | null; is_designation_optional: number | null }>();
  if (!row?.id?.trim()) return null;
  return { omakaseStaffId: row.id, enabled: row.enabled === null
    ? row.id !== '__none__' && row.is_active === 1 && row.deleted_at === null && row.is_designation_optional === 1
    : row.enabled === 'true' };
}

export async function recordHotelQuoteRequest(db: D1Database, accountId: string, present: boolean) {
  const key = present ? 'hotel_quote_present_liff_count' : 'hotel_quote_last_missing_at';
  await db.prepare(`INSERT INTO account_settings(id, line_account_id, key, value) VALUES (?, ?, ?, ?)
    ON CONFLICT(line_account_id, key) DO UPDATE SET value = ${present ? "CAST(COALESCE(CAST(account_settings.value AS INTEGER), 0) + 1 AS TEXT)" : 'excluded.value'}`)
    .bind(crypto.randomUUID(), accountId, key, present ? '1' : new Date().toISOString()).run();
}
