import { useRef } from 'react';
import { addDays, formatJpLong } from '../lib/datetime.js';
import { HiddenDateInput } from './forms/controls.js';
import Button from './ui/button/index.js';
import Icon from './ui/icon.js';

/** 飲食店・サロン・標準で同じ、1日送りと端末のカレンダー。 */
export default function BookingDateNavigation({ date, today, max, onDate }: {
  date: string; today: string; max?: string; onDate: (date: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  function pick(next: string) { if (next >= today && (!max || next <= max)) onDate(next); }
  function open() {
    try { input.current?.showPicker(); } catch { input.current?.click(); }
  }
  return <>
    <div className="flex items-center gap-2">
      <Button variant="restaurant-arrow" aria-label="前の日" disabled={date <= today} onClick={() => pick(addDays(date, -1))}><Icon name="chevron-left" className="h-5 w-5" /></Button>
      <Button variant="restaurant-date" type="button" aria-label="日にちを選ぶ" onClick={open}><Icon name="calendar" className="h-4 w-4 shrink-0" />{formatJpLong(date)}</Button>
      <Button variant="restaurant-arrow" aria-label="次の日" disabled={!!max && date >= max} onClick={() => pick(addDays(date, 1))}><Icon name="chevron-right" className="h-5 w-5" /></Button>
    </div>
    <HiddenDateInput ref={input} min={today} max={max} value={date} aria-label="ほかの日" tabIndex={-1} onChange={e => e.target.value && pick(e.target.value)} />
  </>;
}
