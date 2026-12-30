

// ============================================================
// Admin: event_slots CRUD
// ============================================================

export async function ownsEvent(
  db: D1Database,
  event_id: string,
  account_id: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT id FROM events
        WHERE id = ? AND deleted_at IS NULL AND (
          (target_type = 'single' AND line_account_id = ?)
          OR (target_type = 'multi-account-dedup'
              AND EXISTS (SELECT 1 FROM json_each(account_ids) WHERE value = ?))
        )`,
    )
    .bind(event_id, account_id, account_id)
    .first<{ id: string }>();
  return row != null;
}

export interface SlotInput {
  starts_at?: string;
  ends_at?: string;
  capacity?: number | null;
  is_active?: number;
  sort_order?: number;
  /** 一括追加の再送防止キー。同じイベント内で一意。 */
  client_key?: string | null;
}

const INSTANT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|([+-])(\d{2}):(\d{2}))$/;

/** 時差の無い日時や存在しない暦日は受け取らず、Z か ±HH:MM が付いた実在の日時だけを受け取る。 */
function isInstant(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = INSTANT_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[7] !== 'Z') {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (
    calendar.getUTCFullYear() !== year
    || calendar.getUTCMonth() !== month - 1
    || calendar.getUTCDate() !== day
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

/** 送られてきた開始・終了だけを調べる。保存済みの値は調べない。 */
export function slotInstantsValid(s: { starts_at?: unknown; ends_at?: unknown }): boolean {
  return [s.starts_at, s.ends_at].every((value) => value === undefined || isInstant(value));
}

const SQLITE_JULIANDAY_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;

/** SQLite の julianday が数値として解釈できる日時形式かどうかを判定する。 */
export function hasSqliteJuliandayInstant(value: string): boolean {
  const match = SQLITE_JULIANDAY_PATTERN.exec(value);
  if (!match) return false;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);
    const valid24 = hour === 24 && minute === 0 && second === 0;
    if ((!valid24 && hour > 23) || minute > 59 || second > 59) return false;
  }
  if (match[7] && match[7] !== 'Z') {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetMinute > 59 || offsetHour * 60 + offsetMinute > 14 * 60) return false;
  }
  return true;
}

/** Z と ±HH:MM が混ざっても実時刻で前後を比べ、解釈できない保存値だけ後ろへ回して文字列順へ落とす。 */
export function compareSlotInstants(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  const fa = Number.isFinite(ta);
  const fb = Number.isFinite(tb);
  if (fa && fb) return ta - tb;
  if (fa !== fb) return fa ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function validateSlotInput(s: SlotInput, isCreate: boolean): { ok: true } | { ok: false; code: string } {
  if (isCreate) {
    if (typeof s.starts_at !== 'string' || typeof s.ends_at !== 'string') {
      return { ok: false, code: 'invalid_slot_range' };
    }
    if (compareSlotInstants(s.starts_at, s.ends_at) >= 0) return { ok: false, code: 'invalid_slot_range' };
  } else {
    if (s.starts_at != null && typeof s.starts_at !== 'string') return { ok: false, code: 'invalid_slot_range' };
    if (s.ends_at != null && typeof s.ends_at !== 'string') return { ok: false, code: 'invalid_slot_range' };
    if (s.starts_at != null && s.ends_at != null && compareSlotInstants(s.starts_at, s.ends_at) >= 0) {
      return { ok: false, code: 'invalid_slot_range' };
    }
  }
  if (s.capacity != null && (!Number.isInteger(s.capacity) || (s.capacity as number) < 1)) {
    return { ok: false, code: 'invalid_capacity' };
  }
  if (s.is_active != null && s.is_active !== 0 && s.is_active !== 1) {
    return { ok: false, code: 'invalid_is_active' };
  }
  if (s.sort_order != null && !Number.isInteger(s.sort_order)) {
    return { ok: false, code: 'invalid_sort_order' };
  }
  if (
    s.client_key != null &&
    (typeof s.client_key !== 'string' || s.client_key.length === 0 || s.client_key.length > 200)
  ) {
    return { ok: false, code: 'invalid_client_key' };
  }
  return { ok: true };
}
