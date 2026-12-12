import Icon from '../../components/ui/icon.js';
import { HiddenDateInput, RestaurantDayChoices, RestaurantTimeChoices, FieldError } from '../../components/forms/controls.js';
import Button from '../../components/ui/button/index.js';
import { useRef } from 'react';
import type { RestaurantCustomerSlot, RestaurantUnavailableReason } from '@line-crm/shared';
import {
  addDays,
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
  const otherRef = useRef<HTMLInputElement>(null);
  const day = days[date];

  // 帯の日で、空きが1つも無い日を注に出す (今日は営業が終わっただけのことが多いので外す)。
  const noted = strip.filter((d) => d !== today && unavailableDay(days[d]));
  const note = closedNote(noted, reasons);
  const reasonOf = (d: string) => {
    const r = reasons[d], v = days[d];
    if (r && Object.hasOwn(UNAVAILABLE_LABEL, r)) return UNAVAILABLE_LABEL[r];
    return Array.isArray(v) && v.length ? '満席' : '受付なし';
  };


  function openOther() {
    const el = otherRef.current;
    if (!el) return;
    try {
      el.showPicker();
    } catch {
      el.click();
    }
  }

  return <div className="space-y-3" data-design-node="KRppA">
    <h2 className="text-xl font-bold text-ink">人数と日時を選んでください</h2>
    <div className="flex items-center gap-2">
      <span id="seat-guest" className="flex-1 text-xs leading-[18px] font-semibold text-liff-sub">{guestLabel}</span>
      <Button variant="restaurant-control" aria-label="人数を減らす" disabled={guestCount<=1} onClick={()=>onGuest(guestCount-1)}>−</Button>
      <span aria-live="polite" className="text-[15px] leading-[23px] font-bold text-ink">{`${guestCount}名`}</span>
      <Button variant="restaurant-control" aria-label="人数を増やす" disabled={guestCount>=100} onClick={()=>onGuest(guestCount+1)}>＋</Button>
    </div>
    <p className="text-xs leading-[18px] font-semibold text-liff-sub">{dateLabel}</p>
    <div className="flex items-center gap-2">
      <Button variant="restaurant-arrow" aria-label="前の日" disabled={date <= today} onClick={() => onDate(addDays(date, -1))}><Icon name="chevron-left" className="h-5 w-5" /></Button>
      <Button variant="restaurant-date" type="button" aria-label="日にちを選ぶ" onClick={openOther}><Icon name="calendar" className="h-4 w-4 shrink-0" />{longDate(date).trim()}</Button>
      <Button variant="restaurant-arrow" aria-label="次の日" onClick={() => onDate(addDays(date, 1))}><Icon name="chevron-right" className="h-5 w-5" /></Button>
    </div>
    <HiddenDateInput ref={otherRef} min={today} value={date} aria-label="ほかの日" tabIndex={-1} onChange={e=>e.target.value&&onDate(e.target.value)} />
    <RestaurantDayChoices value={date} onChange={onDate} options={strip.map((d) => ({
      value: d,
      weekday: weekday(d),
      day: String(Number(d.slice(8))),
      accessibleLabel: unavailableDay(days[d]) ? `${longDate(d).trim()} ${reasonOf(d)}` : longDate(d).trim(),
      available: !unavailableDay(days[d]),
    }))} />
    {day==='loading'||day===undefined ? <p role="status" className="text-xs text-liff-sub">空きを読み込んでいます…</p>
      : day==='error' ? <p className="text-[13px] leading-5 text-liff-sub">空きを読み込めませんでした。<Button variant="text" onClick={onRetry}>もう一度読み込む</Button></p>
      : day==='closed'||!day.length ? <p className="text-[13px] leading-5 text-liff-sub">この日は予約を受け付けていません。ほかの日を選んでください。</p>
      : <RestaurantTimeChoices value={startsAt} onChange={onTime} options={day.map(s => ({ value: s.startsAt, label: zonedParts(s.startsAt, timeZone).hm, accessibleLabel: `${zonedParts(s.startsAt, timeZone).hm} ${slotLabel(s)}`, available: s.available }))} />}
    {Array.isArray(day)&&day.some(s=>!s.available) && <p className="flex items-center gap-3 rounded-(--liff-radius) bg-liff-note px-4 py-3 text-[13px] leading-5 text-liff-sub"><Icon name="info" tone="info" className="h-4 w-4 shrink-0" />{day.filter(s=>!s.available).map(s=>zonedParts(s.startsAt,timeZone).hm).join('・')} は満席です</p>}
    {note&&<p className="text-xs leading-[18px] text-liff-sub">{note}</p>}
    {error&&<FieldError>{error}</FieldError>}
  </div>;
}
