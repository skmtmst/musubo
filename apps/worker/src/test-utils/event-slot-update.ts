type Slot = { id: string; event_id: string; deleted_at: string | null; [key: string]: unknown };
type Booking = { slot_id?: string; status: string };

export function runEventSlotUpdate(
  sql: string, bound: unknown[], slots: Slot[], bookings: Booking[], waitlist: Array<Record<string, unknown>>,
) {
  const unchanged = { success: true, meta: { changes: 0 } };
  const setPart = sql.substring('UPDATE event_slots SET '.length, sql.indexOf(' WHERE'));
  const whereStart = (setPart.match(/\?/g) ?? []).length;
  const slot = slots.find(row => row.id === bound[whereStart]);
  if (!slot) return unchanged;
  if (sql.includes('AND event_id = ?') && slot.event_id !== bound[whereStart + 1]) return unchanged;
  if (sql.includes('deleted_at IS NULL') && slot.deleted_at != null) return unchanged;
  if (sql.includes('AND version = ?') && (slot.version ?? 1) !== bound.at(-1)) return unchanged;
  if (sql.includes('NOT EXISTS') && (
    bookings.some(row => row.slot_id === slot.id && ['requested', 'confirmed'].includes(row.status))
    || waitlist.some(row => row.slot_id === slot.id && ['offered', 'accepted'].includes(String(row.status)))
  )) return unchanged;

  let valueIndex = 0;
  for (const column of setPart.split(',').map(value => value.trim())) {
    if (/^version\s*=\s*version\s*\+\s*1$/.test(column)) {
      slot.version = ((slot.version ?? 1) as number) + 1;
      continue;
    }
    const assignment = /^(\w+)\s*=\s*(\?|strftime)/.exec(column);
    if (assignment?.[2] === '?') slot[assignment[1]] = bound[valueIndex++];
  }
  return { success: true, meta: { changes: 1 } };
}
