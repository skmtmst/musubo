import { addDays, formatJpLong } from '../lib/datetime.js';
import { OverlayDateInput } from './forms/controls.js';
import Button from './ui/button/index.js';
import Icon from './ui/icon.js';

/** 飲食店・サロン・標準で同じ、1日送りと端末のカレンダー。 */
export default function BookingDateNavigation({ date, today, max, onDate, onOpenCalendar }: {
  date: string; today: string; max?: string; onDate: (date: string) => void;
  /** 渡すと、端末のカレンダーの代わりに画面のカレンダーを開く。 */
  onOpenCalendar?: () => void;
}) {
  function pick(next: string) { if (next >= today && (!max || next <= max)) onDate(next); }
  return <div className="flex items-center gap-2">
    <Button variant="restaurant-arrow" aria-label="前の日" disabled={date <= today} onClick={() => pick(addDays(date, -1))}><Icon name="chevron-left" className="h-5 w-5" /></Button>
    {onOpenCalendar
      ? <Button variant="restaurant-date" type="button" aria-label="日にちを選ぶ" aria-haspopup="dialog" onClick={onOpenCalendar}><Icon name="calendar" className="h-4 w-4 shrink-0" />{formatJpLong(date)}</Button>
      : <div className="relative flex min-w-0 flex-1 rounded-(--liff-radius) focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-liff-primary">
        <Button variant="restaurant-date" type="button" aria-hidden="true" tabIndex={-1}><Icon name="calendar" className="h-4 w-4 shrink-0" />{formatJpLong(date)}</Button>
        <OverlayDateInput min={today} max={max} value={date} aria-label="日にちを選ぶ" onChange={e => e.target.value && pick(e.target.value)} />
      </div>}
    <Button variant="restaurant-arrow" aria-label="次の日" disabled={!!max && date >= max} onClick={() => pick(addDays(date, 1))}><Icon name="chevron-right" className="h-5 w-5" /></Button>
  </div>;
}
