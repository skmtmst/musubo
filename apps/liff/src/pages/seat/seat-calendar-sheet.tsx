import { useEffect, useState } from 'react';
import Button from '../../components/ui/button/index.js';
import ConfirmDialog from '../../components/ui/confirm-dialog.js';
import Icon from '../../components/ui/icon.js';

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;

export type CalendarDay = {
  /** 日の下に出す字（空き・残り2・満席・休み）。まだ読んでいない日は undefined。 */
  mark?: string;
  /** 押せるか。満席の日は押せる（近い空き日と、空いたら知らせるを出すため）。 */
  available: boolean;
  full: boolean;
  accessibleLabel: string;
};

const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const shiftMonth = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);
/** その月の、今日からの日。 */
export function monthDates(month: string, today: string): string[] {
  return Array.from({ length: daysInMonth(month) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`).filter((d) => d >= today);
}

/** 日付の枠から開く、月ごとのカレンダー。日を押すとその日へ飛んで閉じる。帯と同じ字で空きを出す。 */
export default function SeatCalendarSheet({ open, date, today, dayOf, onNeedDays, onPick, onClose }: {
  open: boolean;
  date: string;
  today: string;
  dayOf: (date: string) => CalendarDay;
  /** 見えている月の日を渡す。まだ読んでいない日の空きだけ読む。 */
  onNeedDays: (dates: string[]) => void;
  onPick: (date: string) => void;
  onClose: () => void;
}) {
  const [month, setMonth] = useState(date.slice(0, 7));
  useEffect(() => { if (open) setMonth(date.slice(0, 7)); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) onNeedDays(monthDates(month, today)); }, [open, month]); // eslint-disable-line react-hooks/exhaustive-deps
  const count = daysInMonth(month);
  const lead = new Date(`${month}-01T00:00:00Z`).getUTCDay();
  const label = `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
  return (
    <ConfirmDialog open={open} surface="sheet" title="日にちを選ぶ" onCancel={onClose}>
      <div className="mt-3 flex h-11 items-center justify-between">
        <Button variant="icon" type="button" aria-label="前の月" disabled={month <= today.slice(0, 7)} onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="chevron-left" className="h-[18px] w-[18px]" /></Button>
        <p aria-live="polite" className="text-[15px] font-bold text-ink">{label}</p>
        <Button variant="icon" type="button" aria-label="次の月" onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="chevron-right" className="h-[18px] w-[18px]" /></Button>
      </div>
      <div aria-hidden="true" className="mt-1 mb-2 grid grid-cols-7">
        {WEEKDAYS.map((w, i) => <span key={w} className={`text-center text-[11px] ${i === 0 ? 'text-liff-sun' : i === 6 ? 'text-liff-sat' : 'text-liff-sub'}`}>{w}</span>)}
      </div>
      {/* 月によって高さが変わると下の［閉じる］が動くので、いつも6週ぶんの高さを取る。 */}
      <div role="group" aria-label={`${label}の日にち`} className="grid min-h-[284px] grid-cols-7 content-start gap-y-1">
        {Array.from({ length: lead }, (_, i) => <span key={`pad-${i}`} aria-hidden="true" />)}
        {Array.from({ length: count }, (_, i) => {
          const d = `${month}-${String(i + 1).padStart(2, '0')}`;
          const past = d < today;
          const info = past ? null : dayOf(d);
          return (
            <Button key={d} variant="calendarDay" type="button" selected={d === date} unavailable={past || !info?.available} full={!!info?.full}
              aria-pressed={d === date} aria-label={past ? `${i + 1}日 過ぎた日` : info!.accessibleLabel}
              disabled={past || !info?.available}
              onClick={() => { onPick(d); onClose(); }}>
              <span className="liff-num text-[15px] leading-5">{i + 1}</span>
              <span className="min-h-[14px] text-[11px] leading-[14px] whitespace-nowrap">{info?.mark}</span>
            </Button>
          );
        })}
      </div>
    </ConfirmDialog>
  );
}
