import { readFirstMessageIdentity } from './getting-started-first-message.js';

/**
 * はじめにやること「予約の流れを試す」（飲食店）。
 * 店の人が自分の LINE で 友だち追加 → 予約 → 完了メッセージ → 予約台帳 を1件通して確かめる。
 * 予約はお客さまと同じ道を通る普通の予約で、ここでは読むだけ（取り消しは予約台帳と同じ口で行う）。
 * 進み具合は account_settings に担当者ごとに持つ。表・列は足さない。
 */
const KEY_PREFIX = 'onboarding.booking-trial:';
/** 予約が入ってからこの時間たっても完了メッセージを送れていなければ、接続の確認を案内する。 */
const NOTICE_STALLED_MS = 60_000;

type Scope = { accountId: string; staffId: string };
export type BookingTrialOutcome = 'cancel' | 'keep';

interface State {
  startedAt?: string;
  completedAt?: string;
  outcome?: BookingTrialOutcome;
  reservationId?: string;
}

interface ReservationRow { id: string; starts_at: string; guest_count: number; created_at: string }

export interface BookingTrialState {
  accountName: string | null;
  friendUrl: string | null;
  verificationPending: boolean;
  steps: { friend: boolean; booking: boolean; notice: boolean; ledger: boolean };
  reservation: { id: string; startsAt: string; guestCount: number } | null;
  noticeStalled: boolean;
  completed: boolean;
}

async function readState(db: D1Database, scope: Scope): Promise<{ value: string } | null> {
  return db.prepare('SELECT value FROM account_settings WHERE line_account_id=? AND key=?')
    .bind(scope.accountId, KEY_PREFIX + scope.staffId).first<{ value: string }>();
}

async function saveState(db: D1Database, scope: Scope, old: { value: string } | null, next: State): Promise<void> {
  const value = JSON.stringify(next);
  if (!old) {
    await db.prepare('INSERT OR IGNORE INTO account_settings(id,line_account_id,key,value) VALUES(?,?,?,?)')
      .bind(crypto.randomUUID(), scope.accountId, KEY_PREFIX + scope.staffId, value).run();
    return;
  }
  await db.prepare(`UPDATE account_settings SET value=?, updated_at=strftime('%Y-%m-%dT%H:%M:%f','now','+9 hours'),
      confirmation_revision=confirmation_revision+1 WHERE line_account_id=? AND key=? AND value=?`)
    .bind(value, scope.accountId, KEY_PREFIX + scope.staffId, old.value).run();
}

const stateOf = (row: { value: string } | null): State => (row ? JSON.parse(row.value) as State : {});

/** 自分の LINE から、この手順を始めた後に入った確定済みの予約（いちばん新しい1件）。 */
function findReservation(db: D1Database, scope: Scope, lineUserId: string, startedAt: string): Promise<ReservationRow | null> {
  return db.prepare(`SELECT r.id, r.starts_at, r.guest_count, r.created_at FROM rt_reservations r
      JOIN rt_stores s ON s.id = r.store_id
      WHERE s.line_account_id = ? AND r.line_uid = ? AND r.source = 'line' AND r.status IN ('confirmed','seated','visited')
        AND julianday(r.created_at) >= julianday(?)
      ORDER BY julianday(r.created_at) DESC, r.id LIMIT 1`)
    .bind(scope.accountId, lineUserId, startedAt).first<ReservationRow>();
}

export async function readBookingTrial(db: D1Database, scope: Scope, now = Date.now()): Promise<BookingTrialState> {
  const row = await readState(db, scope);
  let state = stateOf(row);
  if (!state.startedAt) {
    state = { ...state, startedAt: new Date(now).toISOString() };
    await saveState(db, scope, row, state);
  }
  const identity = await readFirstMessageIdentity(db, scope);
  const base = { accountName: identity.accountName, friendUrl: identity.friendUrl, verificationPending: identity.verificationPending };
  if (state.completedAt) {
    const kept = state.reservationId
      ? await db.prepare('SELECT id, starts_at, guest_count, created_at FROM rt_reservations WHERE id = ?').bind(state.reservationId).first<ReservationRow>()
      : null;
    return { ...base, verificationPending: false, steps: { friend: true, booking: true, notice: true, ledger: true },
      reservation: kept ? { id: kept.id, startsAt: kept.starts_at, guestCount: kept.guest_count } : null, noticeStalled: false, completed: true };
  }
  const friend = Boolean(identity.lineUserId && identity.friendReady);
  const reservation = friend ? await findReservation(db, scope, identity.lineUserId!, state.startedAt!) : null;
  const notice = reservation
    ? Boolean(await db.prepare('SELECT 1 FROM rt_customer_notice_outbox WHERE reservation_id = ? AND sent_at IS NOT NULL LIMIT 1').bind(reservation.id).first())
    : false;
  const createdAt = reservation ? Date.parse(reservation.created_at.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(reservation.created_at) ? '' : 'Z')) : Number.NaN;
  return {
    ...base,
    steps: { friend, booking: Boolean(reservation), notice, ledger: Boolean(reservation) },
    reservation: reservation ? { id: reservation.id, startsAt: reservation.starts_at, guestCount: reservation.guest_count } : null,
    noticeStalled: Boolean(reservation) && !notice && Number.isFinite(createdAt) && now - createdAt > NOTICE_STALLED_MS,
    completed: false,
  };
}

/** 4つそろっているときだけ完了にする。そろっていなければ null。 */
export async function completeBookingTrial(db: D1Database, scope: Scope, outcome: BookingTrialOutcome, now = Date.now()): Promise<BookingTrialState | null> {
  const current = await readBookingTrial(db, scope, now);
  if (current.completed) return current;
  if (!current.steps.friend || !current.steps.booking || !current.steps.notice || !current.steps.ledger || !current.reservation) return null;
  const row = await readState(db, scope);
  await saveState(db, scope, row, { ...stateOf(row), completedAt: new Date(now).toISOString(), outcome, reservationId: current.reservation.id });
  return readBookingTrial(db, scope, now);
}

export async function hasCompletedBookingTrial(db: D1Database, scope: Scope): Promise<boolean> {
  return Boolean(stateOf(await readState(db, scope)).completedAt);
}
