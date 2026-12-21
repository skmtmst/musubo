/*
 * お客さまのイベント画面の日時の書き方。
 *
 * 日時はイベントの時間帯で出す（要件 V6-29：時刻は世界時で保存し、表示はイベントの時間帯。初期値は日本時間）。
 * いまのイベントは時間帯の設定を持たず、管理画面の入力と LINE のお知らせも日本時間なので、日本時間に固定する。
 * 端末の時間帯で書くと、時差のある端末（例：タイ）では会場の時刻より早く見える。
 */
export const EVENT_TIME_ZONE = 'Asia/Tokyo';

const EMPTY = '—';

const eventFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: EVENT_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * 保存値を瞬間として読む。オフセットの無い値は SQLite の世界時として読む
 * （管理画面の共通の日時書式と同じ約束）。読めない値は null。
 */
export function parseEventInstant(value: string | null | undefined): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed) && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

interface EventClock {
  day: string;
  time: string;
}

function eventClock(value: string | null | undefined): EventClock | null {
  const date = parseEventInstant(value);
  if (!date) return null;
  const part: Record<string, string> = {};
  for (const item of eventFormatter.formatToParts(date)) part[item.type] = item.value;
  return {
    day: `${part.year}/${part.month}/${part.day}(${part.weekday})`,
    time: `${part.hour}:${part.minute}`,
  };
}

/** 「2026/12/12(土) 00:30」（日本時間）。 */
export function formatEventDateTime(value: string | null | undefined, fallback = EMPTY): string {
  const clock = eventClock(value);
  return clock ? `${clock.day} ${clock.time}` : fallback;
}

/** 「2026/12/12(土)」（日本時間）。 */
export function formatEventDate(value: string | null | undefined, fallback = EMPTY): string {
  return eventClock(value)?.day ?? fallback;
}

/** 「00:30」（日本時間）。 */
export function formatEventTime(value: string | null | undefined, fallback = EMPTY): string {
  return eventClock(value)?.time ?? fallback;
}
