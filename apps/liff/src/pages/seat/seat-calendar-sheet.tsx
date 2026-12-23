import { useEffect, useState } from 'react';
import { FieldError, RestaurantCalendarDay } from '../../components/forms/controls.js';
import Button from '../../components/ui/button/index.js';
import ConfirmDialog from '../../components/ui/confirm-dialog.js';
import Icon from '../../components/ui/icon.js';

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;

export type CalendarDay = {
  /** open＝空きあり、full＝満席（押すと近い空き日と、空いたら知らせるが出る）、off＝休みなど、loading・error＝空きがまだ分からない（押せる）。 */
  state: 'open' | 'full' | 'off' | 'loading' | 'error';
  /** 日の下に出す字（空き・残り2・満席・休み）。帯と同じ。 */
  mark?: string;
  accessibleLabel: string;
};

const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const shiftMonth = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);
/** その月の、予約できる日（今日から最後の日まで）。 */
export function monthDates(month: string, today: string, lastDate?: string): string[] {
  return Array.from({ length: daysInMonth(month) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`).filter((d) => d >= today && (!lastDate || d <= lastDate));
}

/** 日付の枠から開く、月ごとのカレンダー。日を押すとその日へ飛んで閉じる。帯と同じ字で空きを出す。 */
export default function SeatCalendarSheet({ open, date, today, lastDate, dayOf, onNeedDays, onPick, onClose }: {
  open: boolean;
  date: string;
  today: string;
  /** 予約できる最後の日。この先の月へは進めない。 */
  lastDate?: string;
  dayOf: (date: string) => CalendarDay;
  /** 見えている月の日を渡す。まだ読んでいない日の空きだけ読む。 */
  onNeedDays: (dates: string[]) => void;
  onPick: (date: string) => void;
  onClose: () => void;
}) {
  const [month, setMonth] = useState(date.slice(0, 7));
  useEffect(() => { if (open) setMonth(date.slice(0, 7)); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) onNeedDays(monthDates(month, today, lastDate)); }, [open, month]); // eslint-disable-line react-hooks/exhaustive-deps
  const count = daysInMonth(month);
  const lead = new Date(`${month}-01T00:00:00Z`).getUTCDay();
  const failed = open && monthDates(month, today, lastDate).some((d) => dayOf(d).state === 'error');
  const label = `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
  return (
    <ConfirmDialog open={open} surface="sheet" title="日にちを選ぶ" onCancel={onClose}>
      <div className="flex h-11 items-center justify-between">
        <Button variant="icon" type="button" aria-label="前の月" disabled={month <= today.slice(0, 7)} onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="chevron-left" className="h-[18px] w-[18px]" /></Button>
        <p aria-live="polite" className="text-[15px] font-bold text-ink">{label}</p>
        <Button variant="icon" type="button" aria-label="次の月" disabled={!!lastDate && month >= lastDate.slice(0, 7)} onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="chevron-right" className="h-[18px] w-[18px]" /></Button>
      </div>
      <div aria-hidden="true" className="mt-1 mb-2 grid grid-cols-7">
        {WEEKDAYS.map((w, i) => <span key={w} className={`text-center text-[11px] ${i === 0 ? 'text-liff-sun' : i === 6 ? 'text-liff-sat' : 'text-liff-sub'}`}>{w}</span>)}
      </div>
      {/* 月によって高さが変わると下の［閉じる］が動くので、いつも6週ぶんの高さを取る。 */}
      <div role="group" aria-label={`${label}の日にち`} className="grid min-h-[284px] grid-cols-7 content-start gap-y-1">
        {Array.from({ length: lead }, (_, i) => <span key={`pad-${i}`} aria-hidden="true" />)}
        {Array.from({ length: count }, (_, i) => {
          const d = `${month}-${String(i + 1).padStart(2, '0')}`;
          const outside = d < today || (!!lastDate && d > lastDate);
          const info = outside ? null : dayOf(d);
          return <RestaurantCalendarDay key={d} day={i + 1} selected={d === date} mark={info?.mark}
            label={info ? info.accessibleLabel : `${i + 1}日 ${d < today ? '過ぎた日' : '受付前'}`}
            off={!info || info.state === 'off'} full={info?.state === 'full'} loading={info?.state === 'loading'}
            onClick={() => { onPick(d); onClose(); }} />;
        })}
      </div>
      {failed && <div className="mt-1 text-[13px] leading-5 text-liff-sub"><FieldError tone="inherit">空きを読み込めなかった日があります。<Button variant="text" type="button" onClick={() => onNeedDays(monthDates(month, today, lastDate))}>もう一度読み込む</Button></FieldError></div>}
    </ConfirmDialog>
  );
}
