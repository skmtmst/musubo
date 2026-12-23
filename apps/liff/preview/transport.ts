import { customerLookPublicSettings, jstDateOffset, defaultRestaurantReservationForm } from '@line-crm/shared';
import type { PreviewConfig } from '@line-crm/shared';

/** この見本内だけの応答。未知の要求も外へ送らず失敗させる。認証値や顧客データを使わない。 */
export function createPreviewTransport(config: PreviewConfig, now = new Date()): typeof fetch {
  const date = jstDateOffset(1, now);
  const start = new Date(`${date}T13:00:00+09:00`).toISOString();
  const end = new Date(`${date}T14:00:00+09:00`).toISOString();
  const menu = { id: 'sample-menu', name: config.kind === 'consult' ? '個別相談' : 'カット', category_label: null, description: config.kind === 'consult' ? 'ご相談の内容をお聞かせください' : 'カウンセリングを含むメニューです', duration_minutes: 60, buffer_after_minutes: 0, base_price: config.kind === 'consult' ? 0 : 5000, price_mode: config.kind === 'consult' ? 'free' : 'fixed', sort_order: 0, ...(config.kind === 'consult' ? { meeting_mode: 'customer_choice', meeting_in_person_location: '店舗の相談室', meeting_online_url: 'https://example.invalid/meeting' } : {}) };
  const staff = { id: 'sample-staff', display_name: config.kind === 'consult' ? '相談担当' : '担当スタッフ', is_designation_optional: 0, role: null, bio: null, profile_image_url: null, duration_minutes: 60, price: menu.base_price };
  let held: Record<string, unknown> | null = null;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'https://preview.invalid');
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    const ok = (data: unknown) => json({ success: true, data });
    const path = url.pathname;
    if (url.origin !== 'https://preview.invalid' && url.origin !== window.location.origin) return json({ success: false, error: 'preview_only' }, 403);
    if (method === 'GET') {
      if (path === '/api/liff/config') return ok({ accountId: 'sample-account', accountName: config.accountName, style: config.kind === 'consult' ? 'consult' : config.kind === 'restaurant' ? 'restaurant' : config.kind === 'event' ? 'lesson' : 'salon', customerLook: config.look });
      if (path === '/api/liff/customer-look') return ok({ look: config.look, version: 0, settings: customerLookPublicSettings(config.look) });
      if (path === '/api/liff/booking/me') return json({upcoming:[],past:[]});
      if (path === '/api/liff/booking/me/sample-booking/reminders') return json({timeZone:'Asia/Tokyo',reminders:[]});
      if (path.endsWith('/booking/settings')) return json({ ...customerLookPublicSettings(config.look), approval_mode: 'automatic', cancel_deadline_minutes_before: 1440, liff_calendar_mode: 'week-first', booking_window_days: 60 });
      if (path.endsWith('/booking/menus')) return json({ menus: [menu] });
      if (path.endsWith('/booking/last-booking')) return json({ available: false });
      if (path === '/api/liff/booking/menus/sample-menu/staff') return json({ staff: [staff] });
      if (path.endsWith('/addons') || path.endsWith('/entitlements') || path.endsWith('/store-photos')) return ok([]);
      if (path.endsWith('/cost-estimate')) return ok({ cancellation: { enabled: false, version: 0, price: menu.base_price, cardRequired: false, noShowPercent: 0, freeUntil: null, tiers: [{beforeHours: 24,percent: 0},{beforeHours: 0,percent: 0}] }, deposit: { amount: 0 } });
      if (path.endsWith('/booking/availability')) {
        const from = url.searchParams.get('from') ?? date;
        return json({ by_staff: [{ staff_id: staff.id, slots: Array.from({ length: 5 }, (_, i) => ({ date: jstDateOffset(i, new Date(`${from}T03:00:00Z`)), start: '13:00', end: '14:00', remaining: 2 })).concat(config.look.showFullSlots===false?[]:[{date:from,start:'14:00',end:'15:00',remaining:0}]) }] });
      }
      if (path.includes('/restaurant/link/')) return ok({ id: 'sample-store', name: config.accountName, timezone: 'Asia/Tokyo', reservationForm: {version: 0, definition: defaultRestaurantReservationForm()} });
      if (path.endsWith('/restaurant/courses')) return ok([{ id: 'sample-course', name: '季節のコース', price: 5000, durationMinutes: 120, allergens: [] }]);
      if (path.endsWith('/restaurant/referrals') || path.endsWith('/restaurant/reservations')) return ok([]);
      if(path.endsWith('/restaurant/availability/week')) {
        const dates=(url.searchParams.get('dates')??date).split(',');
        const days=await Promise.all(dates.map(async day=>{
          const daily=new URL(url);daily.pathname='/api/liff/restaurant/availability';daily.searchParams.set('date',day);
          const response=await createPreviewTransport(config,now)(daily);
          return (await response.json() as {data:unknown}).data;
        }));
        return ok(days);
      }
      if (path.endsWith('/restaurant/availability')) {
        const day = url.searchParams.get('date') ?? date;
        return ok({ storeId: 'sample-store', date: day, guestCount: Number(url.searchParams.get('guestCount') ?? 2), slots: (config.look.showFullSlots===false?['18:00','19:00']:['18:00','19:00','20:00']).map(hm => ({ startsAt: new Date(`${day}T${hm}:00+09:00`).toISOString(), endsAt: new Date(Date.parse(`${day}T${hm}:00+09:00`) + 7200000).toISOString(), available: hm!=='20:00', remainingTables: hm==='20:00'?0:3, ...(hm==='20:00'?{unavailableReason:'full'}:{}), seatTypes: ['table'] })), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 0 });
      }
      if (path.endsWith('/restaurant/menu')) return ok({ storeId: 'sample-store', storeName: config.accountName, items: [], bookingUrl: null });
      if (path === '/api/liff/events/me') return json({ items: [] });
      if (path.endsWith('/events/sample-event/slots')) return json({ items: config.event?.slots ?? [{ id: 'sample-slot', starts_at: start, ends_at: end, capacity: 10, remaining: 5 },...(config.look.showFullSlots===false?[]:[{id:'sample-full-slot',starts_at:end,ends_at:new Date(Date.parse(end)+3600000).toISOString(),capacity:10,remaining:0}])] });
      if (path.endsWith('/events/sample-event') && config.event) return json({...config.event,id:'sample-event',venue_url:null});
      if (path.endsWith('/events/sample-event')) return json({ id: 'sample-event', name: '体験イベント', venue_name: config.accountName, venue_url: null, image_url: null, description: '初めての方もご参加いただけます。', requires_approval: 0, waitlist_enabled: config.look.showFullSlots!==false&&config.look.waitlistEnabled!==false?1:0, max_bookings_per_friend: null, cancel_deadline_hours_before: 24, base_price: 0 });
    }
    if (method === 'POST') {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
      if (path.endsWith('/booking/requests')) return json({ booking_id: 'sample-booking', status: 'confirmed' });
      if (path.endsWith('/restaurant/holds')) {
        held = { id: 'sample-booking', storeId: 'sample-store', startsAt: body.startsAt, endsAt: new Date(Date.parse(String(body.startsAt)) + 7200000).toISOString(), guestCount: body.guestCount, status: 'pending', version: 1, holdExpiresAt: new Date(Date.now() + 600000).toISOString(), note: null, customerPhone: null, seatType: 'table' };
        return ok(held);
      }
      if (path === '/api/liff/restaurant/reservations/sample-booking/confirm' && held) return ok({ ...held, status: 'confirmed', version: 2, holdExpiresAt: null });
      if (path === '/api/liff/events/sample-event/bookings') {
        if(!config.event&&body.slot_id==='sample-full-slot')return config.look.showFullSlots!==false&&config.look.waitlistEnabled!==false?json({waitlisted:true,slot_id:body.slot_id}):json({error:'waitlist_disabled'},403);
        const slot = config.event?.slots.find(slot => slot.id === body.slot_id);
        if (slot?.remaining != null && slot.remaining <= 0 && config.event?.waitlist_enabled === 1) return json({ id: 'sample-booking', waitlisted: true });
        return json({ id: 'sample-booking', status: config.event?.requires_approval === 1 ? 'requested' : 'confirmed' });
      }
    }
    return json({ success: false, error: 'preview_request_not_supported' }, 400);
  }) as typeof fetch;
}
