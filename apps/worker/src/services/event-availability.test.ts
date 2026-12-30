import { describe, expect, test } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import {
  getSlotsWithRemaining,
  getActiveBookingCountsBySlot,
  getFriendActiveBookingCount,
} from './event-availability.js';

interface SlotRow {
  id: string;
  event_id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  is_active: number;
  sort_order: number;
  deleted_at: string | null;
}

interface BookingRow {
  id: string;
  event_id: string;
  slot_id: string;
  friend_id: string;
  status: string;
  party_size: number;
}

interface WaitlistRow {
  slot_id: string;
  status: string;
  party_size: number;
}

function memDB(state: { slots: SlotRow[]; bookings: BookingRow[]; waitlist?: WaitlistRow[] }): D1Database {
  const db = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first<T>() {
          if (sql.includes("FROM event_bookings") && sql.includes("COUNT(*) AS cnt")) {
            const [event_id, friend_id, ...statuses] = bound as string[];
            const cnt = state.bookings.filter(
              (b) => b.event_id === event_id && b.friend_id === friend_id && statuses.includes(b.status),
            ).length;
            return { cnt } as T;
          }
          return null;
        },
        async run() {
          return { success: true, meta: {} };
        },
        async all<T>() {
          if (sql.includes('FROM event_slots')) {
            const event_id = bound[0] as string;
            const onlyActive = sql.includes('is_active = 1');
            const onlyFuture = sql.includes("julianday('now')") || sql.includes('starts_at >');
            const nowMs = Date.now();
            const filtered = state.slots
              .filter((s) => s.event_id === event_id && s.deleted_at == null)
              .filter((s) => (onlyActive ? s.is_active === 1 : true))
              .filter((s) => (onlyFuture ? Date.parse(s.starts_at) > nowMs : true))
              .sort((a, b) =>
                a.sort_order !== b.sort_order
                  ? a.sort_order - b.sort_order
                  : (Date.parse(a.starts_at) - Date.parse(b.starts_at)) || a.starts_at.localeCompare(b.starts_at),
              );
            return { results: filtered } as { results: T[] };
          }
          if (sql.includes('FROM event_bookings') && sql.includes('GROUP BY slot_id')) {
            const all = bound as string[];
            const statusCount = 2;
            const slotCount = (all.length - statusCount) / 2;
            const slotIds = all.slice(0, slotCount);
            const statuses = all.slice(slotCount, slotCount + statusCount);
            const counts = new Map<string, number>();
            for (const b of state.bookings) {
              if (slotIds.includes(b.slot_id) && statuses.includes(b.status)) {
                counts.set(b.slot_id, (counts.get(b.slot_id) ?? 0) + b.party_size);
              }
            }
            for (const row of state.waitlist ?? []) {
              if (slotIds.includes(row.slot_id) && (row.status === 'offered' || row.status === 'accepted')) {
                counts.set(row.slot_id, (counts.get(row.slot_id) ?? 0) + row.party_size);
              }
            }
            const results = Array.from(counts.entries()).map(([slot_id, active_count]) => ({
              slot_id,
              active_count,
            }));
            return { results: results as T[] };
          }
          return { results: [] };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;
  return db;
}

function slot(over: Partial<SlotRow> = {}): SlotRow {
  return {
    id: 's1',
    event_id: 'e1',
    starts_at: '2099-06-01T10:00:00Z',
    ends_at: '2099-06-01T12:00:00Z',
    capacity: 2,
    is_active: 1,
    sort_order: 0,
    deleted_at: null,
    ...over,
  };
}

function booking(over: Partial<BookingRow> = {}): BookingRow {
  return {
    id: 'b1',
    event_id: 'e1',
    slot_id: 's1',
    friend_id: 'f1',
    status: 'confirmed',
    party_size: 1,
    ...over,
  };
}

describe('getSlotsWithRemaining', () => {
  test('capacity=null → remaining=null', async () => {
    const db = memDB({ slots: [slot({ id: 's1', capacity: null })], bookings: [] });
    const out = await getSlotsWithRemaining(db, 'e1');
    expect(out[0].remaining).toBeNull();
  });

  test('subtracts active bookings (confirmed)', async () => {
    const db = memDB({
      slots: [slot({ id: 's1', capacity: 2 })],
      bookings: [booking({ id: 'b1', slot_id: 's1', status: 'confirmed' })],
    });
    const out = await getSlotsWithRemaining(db, 'e1');
    expect(out[0].remaining).toBe(1);
    expect(out[0].active_count).toBe(1);
  });

  test('subtracts requested as well as confirmed', async () => {
    const db = memDB({
      slots: [slot({ id: 's1', capacity: 2 })],
      bookings: [
        booking({ id: 'b1', slot_id: 's1', status: 'requested' }),
        booking({ id: 'b2', slot_id: 's1', status: 'confirmed' }),
      ],
    });
    const out = await getSlotsWithRemaining(db, 'e1');
    expect(out[0].remaining).toBe(0);
  });

  test('subtracts every seat in a multi-person booking', async () => {
    const db = memDB({
      slots: [slot({ id: 's1', capacity: 4 })],
      bookings: [booking({ id: 'b1', slot_id: 's1', party_size: 3 })],
    });
    const out = await getSlotsWithRemaining(db, 'e1');
    expect(out[0].remaining).toBe(1);
    expect(out[0].active_count).toBe(3);
  });

  test('期限付き案内で保留した席も残席から引く', async () => {
    const db = memDB({
      slots: [slot({ id: 's1', capacity: 4 })],
      bookings: [booking({ id: 'b1', slot_id: 's1', party_size: 1 })],
      waitlist: [{ slot_id: 's1', status: 'offered', party_size: 2 }],
    });
    const out = await getSlotsWithRemaining(db, 'e1');
    expect(out[0].remaining).toBe(1);
    expect(out[0].active_count).toBe(3);
  });

  test('ignores cancelled / rejected / expired in count', async () => {
    const db = memDB({
      slots: [slot({ id: 's1', capacity: 2 })],
      bookings: [
        booking({ id: 'b1', slot_id: 's1', status: 'cancelled' }),
        booking({ id: 'b2', slot_id: 's1', status: 'rejected' }),
        booking({ id: 'b3', slot_id: 's1', status: 'expired' }),
        booking({ id: 'b4', slot_id: 's1', status: 'no_show' }),
        booking({ id: 'b5', slot_id: 's1', status: 'attended' }),
      ],
    });
    const out = await getSlotsWithRemaining(db, 'e1');
    expect(out[0].remaining).toBe(2);
    expect(out[0].active_count).toBe(0);
  });

  test('hides deleted slots', async () => {
    const db = memDB({
      slots: [slot({ id: 's1', deleted_at: '2099-01-01T00:00:00Z' })],
      bookings: [],
    });
    const out = await getSlotsWithRemaining(db, 'e1');
    expect(out).toEqual([]);
  });

  test('only_active filters out is_active=0', async () => {
    const db = memDB({
      slots: [slot({ id: 's1', is_active: 0 }), slot({ id: 's2', is_active: 1 })],
      bookings: [],
    });
    const out = await getSlotsWithRemaining(db, 'e1', { only_active: true });
    expect(out.map((s) => s.id)).toEqual(['s2']);
  });

  test('only_future filters out past slots', async () => {
    const db = memDB({
      slots: [
        slot({ id: 'past', starts_at: '2000-01-01T00:00:00Z' }),
        slot({ id: 'future', starts_at: '2099-12-31T00:00:00Z' }),
      ],
      bookings: [],
    });
    const out = await getSlotsWithRemaining(db, 'e1', { only_future: true });
    expect(out.map((s) => s.id)).toEqual(['future']);
  });

  test('returns slots sorted by sort_order then starts_at', async () => {
    const db = memDB({
      slots: [
        slot({ id: 'b', sort_order: 1, starts_at: '2099-06-01T09:00:00Z' }),
        slot({ id: 'a', sort_order: 0, starts_at: '2099-06-01T11:00:00Z' }),
        slot({ id: 'd', sort_order: 0, starts_at: '2099-06-01T18:30:00+09:00' }),
        slot({ id: 'c', sort_order: 0, starts_at: '2099-06-01T10:00:00Z' }),
      ],
      bookings: [],
    });
    const out = await getSlotsWithRemaining(db, 'e1');
    expect(out.map((s) => s.id)).toEqual(['d', 'c', 'a', 'b']);
  });

  test('empty slot list returns empty', async () => {
    const db = memDB({ slots: [], bookings: [] });
    expect(await getSlotsWithRemaining(db, 'e1')).toEqual([]);
  });

  test('orders and filters mixed Z and timezone offset slots by actual instant in SQLite', async () => {
    const { db, raw } = createTestD1({ now: () => new Date('2027-10-20T02:00:00Z') });
    try {
      raw.exec(`
        INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
        VALUES ('la1', 'ch1', 'A', 'tok', 'sec');
        INSERT INTO events (id, line_account_id, name) VALUES ('e1', 'la1', 'Event');
        INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active, sort_order) VALUES
          ('past-jst', 'e1', '2027-10-20T10:00:00+09:00', '2027-10-20T11:00:00+09:00', 5, 1, 0),
          ('later-utc', 'e1', '2027-10-20T10:00:00Z', '2027-10-20T11:00:00Z', 5, 1, 0),
          ('earlier-jst', 'e1', '2027-10-20T18:00:00+09:00', '2027-10-20T19:00:00+09:00', 5, 1, 0);
      `);
      const future = await getSlotsWithRemaining(db, 'e1', { only_active: true, only_future: true });
      expect(future.map((s) => s.id)).toEqual(['earlier-jst', 'later-utc']);
    } finally {
      raw.close();
    }
  });

  test('falls back to lexical comparison in SQLite when starts_at uses +0900 and julianday is null', async () => {
    const { db, raw } = createTestD1({ now: () => new Date('2027-10-20T02:00:00Z') });
    try {
      raw.exec(`
        INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
        VALUES ('la1', 'ch1', 'A', 'tok', 'sec');
        INSERT INTO events (id, line_account_id, name) VALUES ('e1', 'la1', 'Event');
        INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active, sort_order) VALUES
          ('past-colonless', 'e1', '2027-10-19T10:00:00+0900', '2027-10-19T11:00:00+0900', 5, 1, 0),
          ('same-day-colonless', 'e1', '2027-10-20T10:00:00+0900', '2027-10-20T11:00:00+0900', 5, 1, 0),
          ('future-colonless', 'e1', '2027-10-21T10:00:00+0900', '2027-10-21T11:00:00+0900', 5, 1, 0),
          ('future-utc', 'e1', '2027-10-20T08:00:00Z', '2027-10-20T09:00:00Z', 5, 1, 0);
      `);
      const future = await getSlotsWithRemaining(db, 'e1', { only_active: true, only_future: true });
      expect(future.map((s) => s.id)).toEqual(['future-utc', 'same-day-colonless', 'future-colonless']);
    } finally {
      raw.close();
    }
  });
});

describe('getActiveBookingCountsBySlot', () => {
  test('returns map of slot_id → active count', async () => {
    const db = memDB({
      slots: [],
      bookings: [
        booking({ id: 'b1', slot_id: 's1', status: 'confirmed' }),
        booking({ id: 'b2', slot_id: 's1', status: 'requested' }),
        booking({ id: 'b3', slot_id: 's2', status: 'confirmed' }),
        booking({ id: 'b4', slot_id: 's2', status: 'cancelled' }),
      ],
    });
    const counts = await getActiveBookingCountsBySlot(db, ['s1', 's2', 's3']);
    expect(counts.get('s1')).toBe(2);
    expect(counts.get('s2')).toBe(1);
    expect(counts.get('s3')).toBeUndefined();
  });

  test('empty input returns empty map', async () => {
    const db = memDB({ slots: [], bookings: [] });
    expect((await getActiveBookingCountsBySlot(db, [])).size).toBe(0);
  });
});

describe('getFriendActiveBookingCount', () => {
  test('counts requested + confirmed only for given event/friend', async () => {
    const db = memDB({
      slots: [],
      bookings: [
        booking({ id: 'b1', event_id: 'e1', friend_id: 'f1', status: 'confirmed' }),
        booking({ id: 'b2', event_id: 'e1', friend_id: 'f1', status: 'requested' }),
        booking({ id: 'b3', event_id: 'e1', friend_id: 'f1', status: 'cancelled' }),
        booking({ id: 'b4', event_id: 'e1', friend_id: 'f2', status: 'confirmed' }),
        booking({ id: 'b5', event_id: 'e2', friend_id: 'f1', status: 'confirmed' }),
      ],
    });
    expect(await getFriendActiveBookingCount(db, 'e1', 'f1')).toBe(2);
    expect(await getFriendActiveBookingCount(db, 'e1', 'f2')).toBe(1);
    expect(await getFriendActiveBookingCount(db, 'e2', 'f1')).toBe(1);
  });
});
