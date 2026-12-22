import Icon from '../../components/ui/icon.js';
import { RestaurantDayChoices, RestaurantTimeChoices, FieldError } from '../../components/forms/controls.js';
import Button from '../../components/ui/button/index.js';
import BookingDateNavigation from '../../components/booking-date-navigation.js';
import type { RestaurantCustomerSlot, RestaurantUnavailableReason } from '@line-crm/shared';
import {
  closedNote,
  longDate,
  hasOpenSlot,
  slotLabel,
  UNAVAILABLE_LABEL,
  weekday,
  zonedParts,
} from '../../lib/seat-reserve.js';

export type DaySlots = RestaurantCustomerSlot[] | 'loading' | 'error' | 'closed';

/** 選べない日（休み・満席・受付の外）。読み込み中・読み込めなかった日は、休みと決めない。 */
function unavailableDay(v: DaySlots | undefined): boolean {
  return v === 'closed' || (Array.isArray(v) && !hasOpenSlot(v));
}

/**
 * ① 人数・日時 (V8)。人数は増減。日にちは枠付きの日付ボタン（端末のカレンダー）・左右で1日ずつ・下に7日の帯。
 * 時刻は内側4列の札。コースは次の段で選ぶ。今日より前へは戻れない。
 * 選べない時刻 (満席) と日 (休み・満席) は押せない。帯の日で選べない日は、時刻の下に理由つきの注を出す。
 */
export default function SeatPick({
  timeZone,guestLabel='人数',dateLabel='日にち・時間',
  today,
  strip,
  days,
  reasons = {},
  guestCount,
  date,
  startsAt,
  error,
  onGuest,
  onDate,
  onTime,
  onRetry,
}: {
  timeZone: string;
  guestLabel?:string;dateLabel?:string;
  today: string;
  /** 7日の帯の日（選んだ日を必ず含む）。 */
  strip: string[];
  /** 日ごとの空き。帯の日を先に読む。 */
  days: Record<string, DaySlots>;
  /** 空きが無い日の理由（臨時休業・貸切・定休日・満席）。 */
  reasons?: Record<string, RestaurantUnavailableReason | undefined>;
  guestCount: number;
  date: string;
  startsAt: string | null;
  error: string | null;
  onGuest: (n: number) => void;
  onDate: (date: string) => void;
  onTime: (startsAt: string) => void;
  onRetry: () => void;
}) {
  const day = days[date];

  // 帯の日で、空きが1つも無い日を注に出す (今日は営業が終わっただけのことが多いので外す)。
  const noted = strip.filter((d) => d !== today && unavailableDay(days[d]));
  const note = closedNote(noted, reasons);
  const hasFullSlot = (v: DaySlots | undefined) => Array.isArray(v) && v.some(s => !s.available && (!s.unavailableReason || s.unavailableReason === 'full'));
  const reasonOf = (d: string) => {
    const r = reasons[d], v = days[d];
    if (r && Object.hasOwn(UNAVAILABLE_LABEL, r)) return UNAVAILABLE_LABEL[r];
    return hasFullSlot(v) ? '満席' : '受付なし';
  };


  return <div className="space-y-3" data-design-node="KRppA">
    <h2 className="text-xl font-bold text-ink">人数と日時を選んでください</h2>
    <div className="flex items-center gap-2">
      <span id="seat-guest" className="flex-1 text-xs leading-[18px] font-semibold text-liff-sub">{guestLabel}</span>
      <Button variant="restaurant-control" aria-label="人数を減らす" disabled={guestCount<=1} onClick={()=>onGuest(guestCount-1)}>−</Button>
      <span aria-live="polite" className="text-[15px] leading-[23px] font-bold text-ink">{`${guestCount}名`}</span>
      <Button variant="restaurant-control" aria-label="人数を増やす" disabled={guestCount>=100} onClick={()=>onGuest(guestCount+1)}>＋</Button>
    </div>
    <p className="text-xs leading-[18px] font-semibold text-liff-sub">{dateLabel}</p>
    <BookingDateNavigation date={date} today={today} onDate={onDate} />
    <RestaurantDayChoices value={date} onChange={onDate} options={strip.map((d) => ({
      value: d,
      weekday: weekday(d),
      day: String(Number(d.slice(8))),
      accessibleLabel: unavailableDay(days[d]) ? `${longDate(d).trim()} ${reasonOf(d)}` : longDate(d).trim(),
      available: !unavailableDay(days[d]),
      mark: days[d] === undefined || days[d] === 'loading' || days[d] === 'error' ? undefined : days[d] === 'closed' || (reasons[d] && reasons[d] !== 'full') ? '休み' : reasons[d] === 'full' ? '満席' : Array.isArray(days[d]) && days[d].length === 0 ? 'なし' : hasOpenSlot(Array.isArray(days[d]) ? days[d] as RestaurantCustomerSlot[] : []) ? '空き' : hasFullSlot(days[d]) ? '満席' : '休み',
    }))} />
    {day==='loading'||day===undefined ? (
      <div role="status" aria-busy="true" className="space-y-2">
        <p className="text-xs text-liff-sub">空きを読み込んでいます…</p>
        <div aria-hidden="true" className="grid grid-cols-4 gap-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="liff-shimmer-bone h-11 rounded-(--liff-radius) bg-liff-chip" />
          ))}
        </div>
      </div>
    )
      : day==='error' ? <p className="text-[13px] leading-5 text-liff-sub">空きを読み込めませんでした。<Button variant="text" onClick={onRetry}>もう一度読み込む</Button></p>
      : day==='closed' || (Array.isArray(day) && !day.length && reasons[date] && reasons[date] !== 'full') ? <p className="text-[13px] leading-5 text-liff-sub">この日は予約を受け付けていません。ほかの日を選んでください。</p>
      : !day.length ? <p className="text-[13px] leading-5 text-liff-sub">この日は空いている時刻がありません。</p>
      : <RestaurantTimeChoices value={startsAt} onChange={onTime} options={day.map(s => ({ value: s.startsAt, label: zonedParts(s.startsAt, timeZone).hm, accessibleLabel: `${zonedParts(s.startsAt, timeZone).hm} ${slotLabel(s)}`, available: s.available }))} />}
    {Array.isArray(day)&&day.some(s=>!s.available&&(!s.unavailableReason||s.unavailableReason==='full')) && <p className="flex items-center gap-3 rounded-(--liff-radius) bg-liff-note px-4 py-3 text-[13px] leading-5 text-liff-sub"><Icon name="info" tone="info" className="h-4 w-4 shrink-0" />{day.filter(s=>!s.available&&(!s.unavailableReason||s.unavailableReason==='full')).map(s=>zonedParts(s.startsAt,timeZone).hm).join('・')} は満席です</p>}
    {note&&<p className="text-xs leading-[18px] text-liff-sub">{note}</p>}
    {error&&<FieldError>{error}</FieldError>}
  </div>;
}
