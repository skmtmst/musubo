import { customerLookError, type CustomerLook } from './customer-look';
export const PREVIEW_CONFIG = 'musubo:booking-preview:config';
export const PREVIEW_READY = 'musubo:booking-preview:ready';
export const PREVIEW_KINDS = ['salon', 'restaurant', 'consult', 'event'] as const;
export type PreviewKind = typeof PREVIEW_KINDS[number];
export interface PreviewEvent {
  name: string;
  description: string | null;
  image_url: string | null;
  venue_name: string | null;
  requires_approval: number;
  waitlist_enabled: number;
  max_bookings_per_friend: number | null;
  description_centered?: number;
  cancel_deadline_hours_before?: number | null;
  slots: Array<{ id: string; starts_at: string; ends_at: string; capacity: number | null; remaining?: number | null }>;
}
export type PreviewConfig = { type: typeof PREVIEW_CONFIG; kind: PreviewKind; look: CustomerLook; accountName: string; event?: PreviewEvent };
export function readPreviewConfig(raw: unknown): PreviewConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<PreviewConfig>;
  if (value.type !== PREVIEW_CONFIG || !PREVIEW_KINDS.includes(value.kind as PreviewKind)
    || customerLookError(value.look) || typeof value.accountName !== 'string' || value.accountName.length > 200) return null;
  if (value.event !== undefined) {
    const event = value.event;
    if (value.kind !== 'event' || !event || typeof event.name !== 'string' || event.name.length > 255
      || !Array.isArray(event.slots) || event.slots.length > 500
      || [event.description, event.image_url, event.venue_name].some(v => v !== null && typeof v !== 'string')
      || (event.description?.length ?? 0) > 20000 || (event.venue_name?.length ?? 0) > 255
      || ![0, 1].includes(event.requires_approval) || ![0, 1].includes(event.waitlist_enabled)
      || (event.max_bookings_per_friend !== null && (!Number.isSafeInteger(event.max_bookings_per_friend) || event.max_bookings_per_friend < 1))
      || (event.cancel_deadline_hours_before != null && (!Number.isSafeInteger(event.cancel_deadline_hours_before) || event.cancel_deadline_hours_before < 0))
      || event.slots.some(slot => !slot || typeof slot.id !== 'string'
        || typeof slot.starts_at !== 'string' || typeof slot.ends_at !== 'string'
        || !Number.isFinite(Date.parse(slot.starts_at)) || !Number.isFinite(Date.parse(slot.ends_at))
        || Date.parse(slot.ends_at) <= Date.parse(slot.starts_at)
        || (slot.capacity !== null && (!Number.isSafeInteger(slot.capacity) || slot.capacity < 1))
        || (slot.remaining != null && (!Number.isSafeInteger(slot.remaining) || slot.remaining < 0)))) return null;
    // 公開前の会場URL・認証値・実際の予約枠IDを見本へ渡さない。
    return { type: PREVIEW_CONFIG, kind: value.kind, look: value.look, accountName: value.accountName, event: {
      name: event.name, description: event.description,
      image_url: event.image_url && event.image_url.length <= 8 * 1024 * 1024 && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(event.image_url) ? event.image_url : null,
      venue_name: event.venue_name, requires_approval: event.requires_approval,
      waitlist_enabled: event.waitlist_enabled, max_bookings_per_friend: event.max_bookings_per_friend,
      description_centered: event.description_centered === 1 ? 1 : 0,
      cancel_deadline_hours_before: event.cancel_deadline_hours_before ?? null,
      slots: event.slots.map((slot, index) => ({ id: `sample-slot-${index + 1}`, starts_at: slot.starts_at,
        ends_at: slot.ends_at, capacity: slot.capacity, remaining: slot.remaining ?? null })),
    } } as PreviewConfig;
  }
  return value as PreviewConfig;
}
