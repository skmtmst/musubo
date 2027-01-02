import SegmentedControl from '../../components/ui/segmented-control.js';
import { useEffect, useRef, useState } from 'react';
import DeferredSheet from '../../components/deferred-sheet.js';
import { usePreloadWhenIdle } from '../../lib/deferred-load.js';
import Icon from '../../components/ui/icon.js';
import Card from '../../components/ui/card.js';
import { RestaurantDayChoices, RestaurantTimeChoices, FieldError } from '../../components/forms/controls.js';
import Button from '../../components/ui/button/index.js';
import BookingDateNavigation from '../../components/booking-date-navigation.js';
import type { RestaurantCustomerSlot, RestaurantUnavailableReason } from '@line-crm/shared';
import {
  closedNote,
  dayMarkFor,
  noSlotMessage,
  longDate,
  md,
  hasOpenSlot,
  hasServicePeriodSplit,
  slotLabel,
  slotServicePeriod,
  slotState,
  UNAVAILABLE_LABEL,
  weekday,
  zonedParts,
  type SeatServicePeriod,
} from '../../lib/seat-reserve.js';

const FEW_OPEN_TIME_SLOTS = 5;
/** 日にちの窓は押した時だけ使うので、手が空いた時に読んでおき、押した時はすぐ開く。 */
const loadCalendarSheet = () => import('./seat-calendar-sheet.js');

export type DaySlots = RestaurantCustomerSlot[] | 'loading' | 'error' | 'closed';

/** 選べない日（休み・満席・受付の外）。読み込み中・読み込めなかった日は、休みと決めない。 */
function unavailableDay(v: DaySlots | undefined): boolean {
  return v === 'closed' || (Array.isArray(v) && !hasOpenSlot(v));
}

function dayStripMark(v: DaySlots | undefined, reason: RestaurantUnavailableReason | undefined): string | undefined {
  if (v === undefined || v === 'loading' || v === 'error') return undefined;
  const reasonMark=dayMarkFor(reason);
  if(reasonMark)return reasonMark;
  if (v === 'closed' || (reason && reason !== 'full')) return '休み';
  if (Array.isArray(v)) {
    if (v.length === 0) return reason === 'full' ? '満席' : 'なし';
    const openCount = v.filter((s) => slotState(s) !== 'full').length;
    if (openCount > 0) return openCount <= FEW_OPEN_TIME_SLOTS ? `残り${openCount}` : '空き';
    const hasFull = v.some((s) => !s.available && (!s.unavailableReason || s.unavailableReason === 'full'));
    return reason === 'full' || hasFull ? '満席' : '休み';
  }
  return reason === 'full' ? '満席' : '休み';
}

/**
 * ① 人数・日時 (V8 案C)。人数は増減。日にちは枠付きの日付ボタン（下から出る月ごとのカレンダー）・左右で1日ずつ・下に横へ流せる帯。
 * - 一部空いている日: 営業時間に区切りがある店は「ランチ／ディナー」で切り替え、空いている時刻だけ4列で並べる。
 * - 全部満席の日: 時刻の表は出さず、満席のカード1枚＋［空いたら知らせてもらう］＋近い空き日（最大3つ）を出す。
 */
export default function SeatPick({
  timeZone,
  guestLabel = '人数',
  dateLabel = '日にち・時間',
  today,
  strip,
  band,
  lastDate,
  reveal,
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
  onOpenWaitlist,
  onVisibleStart,
  onNeedDays,
}: {
  timeZone: string;
  guestLabel?: string;
  dateLabel?: string;
  today: string;
  /** 帯のうち、いま見えている7日。 */
  strip: string[];
  /** 横に流せる帯の日ぜんぶ（今日から）。 */
  band: string[];
  /** 予約できる最後の日。分からないときは undefined。 */
  lastDate?: string;
  /** 日を選び直すたびに変わる値。帯を選んだ日へ戻す。 */
  reveal: number;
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
  onTime: (startsAt: string | null) => void;
  onRetry: () => void;
  /** 空いたら知らせるが使える店・時刻のときだけ渡す。 */
  onOpenWaitlist?: () => void;
  /** 帯を流し終わったとき、左端の日を渡す。 */
  onVisibleStart: (date: string) => void;
  /** まだ読んでいない日の空きを読む。 */
  onNeedDays: (dates: string[]) => void;
}) {
  const [manualPeriod, setManualPeriod] = useState<{ date: string; period: SeatServicePeriod } | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  usePreloadWhenIdle(loadCalendarSheet);
  const dates = useRef<HTMLDivElement>(null);
  const hadGuests = useRef(guestCount > 0);
  useEffect(() => {
    if (guestCount > 0 && !hadGuests.current && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) dates.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    hadGuests.current = guestCount > 0;
  }, [guestCount]);
  const day = days[date];
  const hasFullSlot = (v: DaySlots | undefined) =>
    Array.isArray(v) && v.some((s) => !s.available && (!s.unavailableReason || s.unavailableReason === 'full'));
  const isFullSelectedDay =
    Array.isArray(day) && !hasOpenSlot(day) && (reasons[date] === 'full' || hasFullSlot(day));

  // 帯の日で、空きが1つも無い日を注に出す (今日は営業が終わっただけのことが多いので外す。選択中の満席日はカードで伝えるので重ねない)。
  const noted = strip.filter((d) => d !== today && unavailableDay(days[d]) && reasons[d] !== 'party_too_large' && !(isFullSelectedDay && d === date));
  const note = closedNote(noted, reasons);
  const reasonOf = (d: string) => {
    const r = reasons[d], v = days[d];
    if (r && Object.hasOwn(UNAVAILABLE_LABEL, r)) return UNAVAILABLE_LABEL[r];
    return hasFullSlot(v) ? '満席' : '受付なし';
  };

  const openSlots = Array.isArray(day) ? day.filter((s) => slotState(s) !== 'full') : [];
  const split = Array.isArray(day) && openSlots.length > 0 && hasServicePeriodSplit(day);
  const lunchAll = split && Array.isArray(day) ? day.filter((s) => slotServicePeriod(s) === 'lunch') : [];
  const dinnerAll = split && Array.isArray(day) ? day.filter((s) => slotServicePeriod(s) === 'dinner') : [];
  const lunchOpen = openSlots.filter((s) => slotServicePeriod(s) === 'lunch');
  const dinnerOpen = openSlots.filter((s) => slotServicePeriod(s) === 'dinner');
  const selectedSlotPeriod =
    startsAt && Array.isArray(day) ? slotServicePeriod(day.find((s) => s.startsAt === startsAt) ?? day[0]!) : null;
  const activePeriod: SeatServicePeriod =
    manualPeriod?.date === date
      ? manualPeriod.period
      : selectedSlotPeriod ?? (lunchOpen.length > 0 ? 'lunch' : dinnerOpen.length > 0 ? 'dinner' : 'lunch');
  const visibleOpenSlots = split
    ? openSlots.filter((s) => (slotServicePeriod(s) ?? activePeriod) === activePeriod)
    : openSlots;

  const nearbyOpenDates = isFullSelectedDay
    ? Object.entries(days)
        .filter(([d, v]) => d !== date && d >= today && Array.isArray(v) && hasOpenSlot(v))
        .sort(([a], [b]) => {
          const dist = Math.abs(Date.parse(a) - Date.parse(date)) - Math.abs(Date.parse(b) - Date.parse(date));
          return dist !== 0 ? dist : a.localeCompare(b);
        })
        .slice(0, 3)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([d, v]) => {
          const first = (v as RestaurantCustomerSlot[]).find((s) => slotState(s) !== 'full')!;
          return { date: d, firstHm: zonedParts(first.startsAt, timeZone).hm };
        })
    : [];

  return (
    <div className="space-y-3" data-design-node="KRppA">
      <h2 className="text-xl font-bold text-ink">何名さまですか？</h2>
      <div className="flex items-center gap-2">
        <span id="seat-guest" className="flex-1 text-xs leading-[18px] font-semibold text-liff-sub">{guestLabel}</span>
        <Button variant="restaurant-control" aria-label="人数を減らす" disabled={guestCount <= 1} onClick={() => onGuest(guestCount - 1)}>−</Button>
        <span aria-live="polite" className="text-[15px] leading-[23px] font-bold text-ink">{guestCount ? `${guestCount}名` : '未選択'}</span>
        <Button variant="restaurant-control" aria-label="人数を増やす" disabled={guestCount >= 100} onClick={() => onGuest(guestCount + 1)}>＋</Button>
      </div>
      {!guestCount ? <p className="text-[13px] leading-5 text-liff-sub">人数を選ぶと、空いている日が出ます</p> : <div ref={dates} className="space-y-3">
      <p className="text-xs leading-[18px] font-semibold text-liff-sub">{dateLabel}</p>
      <BookingDateNavigation date={date} today={today} max={lastDate} onDate={onDate} onOpenCalendar={() => setCalendarOpen(true)} />
      <RestaurantDayChoices
        value={date}
        onChange={onDate}
        onVisibleStart={onVisibleStart}
        reveal={reveal}
        options={band.map((d) => ({
          value: d,
          weekday: weekday(d),
          day: d.endsWith('-01') ? `${Number(d.slice(5, 7))}/1` : String(Number(d.slice(8))),
          accessibleLabel: unavailableDay(days[d]) ? `${longDate(d).trim()} ${reasonOf(d)}` : longDate(d).trim(),
          available: !unavailableDay(days[d]),
          mark: dayStripMark(days[d], reasons[d]),
        }))}
      />
      {calendarOpen && <DeferredSheet label="日にちを選ぶ" load={loadCalendarSheet} onClose={() => setCalendarOpen(false)}>{(SeatCalendarSheet) => (
      <SeatCalendarSheet open date={date} today={today} lastDate={lastDate} onNeedDays={onNeedDays} onPick={onDate} onClose={() => setCalendarOpen(false)}
        dayOf={(d) => {
          const v = days[d], mark = dayStripMark(v, reasons[d]);
          const state = v === 'error' ? 'error' : v === undefined || v === 'loading' ? 'loading' : mark === '満席' ? 'full' : unavailableDay(v) ? 'off' : 'open';
          return { state, mark, accessibleLabel: `${longDate(d).trim()} ${state === 'loading' ? '空きを読み込み中' : state === 'error' ? '空きを読み込めませんでした' : state === 'off' ? reasonOf(d) : mark ?? ''}`.trim() };
        }} />)}</DeferredSheet>}

      {day === 'loading' || day === undefined ? (
        <div role="status" aria-busy="true" className="space-y-2">
          <p className="text-xs text-liff-sub">空きを読み込んでいます…</p>
          <div aria-hidden="true" className="grid grid-cols-4 gap-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="liff-shimmer-bone h-11 rounded-(--liff-radius) bg-liff-chip" />
            ))}
          </div>
        </div>
      ) : day === 'error' ? (
        <p className="text-[13px] leading-5 text-liff-sub">
          空きを読み込めませんでした。<Button variant="text" onClick={onRetry}>もう一度読み込む</Button>
        </p>
      ) : Array.isArray(day) && !day.length && noSlotMessage(reasons[date],date===today,guestCount) ? (
        <p className="text-[13px] leading-5 text-liff-sub">{noSlotMessage(reasons[date],date===today,guestCount)}</p>
      ) : day === 'closed' || (Array.isArray(day) && !day.length && reasons[date] && reasons[date] !== 'full') ? (
        <p className="text-[13px] leading-5 text-liff-sub">この日は予約を受け付けていません。ほかの日を選んでください。</p>
      ) : openSlots.length > 0 ? (
        <div className="space-y-3">
          {split ? <SegmentedControl label="時間帯" appearance="restaurant-period" value={activePeriod}
            choices={([
              {value:'lunch' as const,label:'ランチ',count:lunchOpen.length,total:lunchAll.length},
              {value:'dinner' as const,label:'ディナー',count:dinnerOpen.length,total:dinnerAll.length},
            ]).map(tab=>({value:tab.value,label:<><span className="text-[13px] leading-[18px]">{tab.label}</span><span className={`liff-num text-[11px] leading-[14px] ${tab.count>0&&activePeriod===tab.value?'font-semibold text-liff-primary':'font-medium text-liff-sub'}`}>{tab.count>0?`空き ${tab.count}`:tab.total>0?'満席':'受付なし'}</span></>}))}
            onChange={period=>{
              if(activePeriod===period)return;
              setManualPeriod({date,period});
              if(startsAt){const picked=Array.isArray(day)?day.find(s=>s.startsAt===startsAt):undefined;if(!picked||(slotServicePeriod(picked)??period)!==period)onTime(null);}
            }}>
            {visibleOpenSlots.length > 0 ? (
              <RestaurantTimeChoices
                value={startsAt}
                onChange={onTime}
                options={visibleOpenSlots.map((s) => ({
                  value: s.startsAt,
                  label: zonedParts(s.startsAt, timeZone).hm,
                  accessibleLabel: `${zonedParts(s.startsAt, timeZone).hm} ${slotLabel(s)}`,
                  available: true,
                }))}
              />
            ) : (
              <p role="status" className="rounded-(--liff-radius) bg-liff-chip px-3.5 py-3 text-center text-[13px] leading-5 text-liff-sub">
                {`${activePeriod === 'lunch' ? 'ランチ' : 'ディナー'}は空いている時刻がありません`}
              </p>
            )}
          </SegmentedControl> : <div>{visibleOpenSlots.length > 0 ? (
              <RestaurantTimeChoices
                value={startsAt}
                onChange={onTime}
                options={visibleOpenSlots.map((s) => ({
                  value: s.startsAt,
                  label: zonedParts(s.startsAt, timeZone).hm,
                  accessibleLabel: `${zonedParts(s.startsAt, timeZone).hm} ${slotLabel(s)}`,
                  available: true,
                }))}
              />
            ) : (
              <p role="status" className="rounded-(--liff-radius) bg-liff-chip px-3.5 py-3 text-center text-[13px] leading-5 text-liff-sub">
                {`${activePeriod === 'lunch' ? 'ランチ' : 'ディナー'}は空いている時刻がありません`}
              </p>
            )}</div>}
          {onOpenWaitlist && (
            <Button variant="restaurant-waitlist-inline" onClick={onOpenWaitlist}>
              <span className="flex min-w-0 items-center gap-2 text-[13px] leading-5 font-semibold text-ink">
                <span className="shrink-0 text-liff-primary" aria-hidden="true">
                  <Icon name="bell" className="h-4 w-4" />
                </span>
                <span className="truncate">ほかの時刻が空いたら知らせる</span>
              </span>
              <span className="shrink-0 text-liff-sub" aria-hidden="true">
                <Icon name="chevron-right" className="h-4 w-4" />
              </span>
            </Button>
          )}
        </div>
      ) : isFullSelectedDay ? (
        <div className="space-y-3.5">
          <Card className="px-4 py-5 text-center">
            <p className="text-[15px] leading-6 font-bold text-ink">{`${longDate(date)}は満席です`}</p>
            <p className="mt-1 text-[13px] leading-5 text-liff-sub">{`${guestCount}名さまで空いている時刻がありません`}</p>
            {onOpenWaitlist && (
              <div className="mx-auto mt-3.5 max-w-[260px]">
                <Button
                  variant="restaurant-waitlist-outline"
                  onClick={onOpenWaitlist}
                >
                  <Icon name="bell" className="h-4 w-4 shrink-0" />
                  空いたら知らせてもらう
                </Button>
              </div>
            )}
          </Card>
          {nearbyOpenDates.length > 0 && (
            <div className="space-y-2">
              <p className="text-[13px] leading-5 font-bold text-ink">近い日なら空いています</p>
              <div className="grid grid-cols-3 gap-2">
                {nearbyOpenDates.map((near) => (
                  <Button
                    key={near.date}
                    variant="secondary"
                    className="min-h-14 flex-col gap-0.5 px-2 py-2"
                    onClick={() => onDate(near.date)}
                  >
                    <span className="liff-num text-[13px] leading-[18px] font-bold text-ink">
                      {`${md(near.date)}（${weekday(near.date)}）`}
                    </span>
                    <span className="liff-num text-xs leading-4 font-semibold text-liff-primary">
                      {`${near.firstHm}〜`}
                    </span>
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : day.length > 0 ? (
        <p className="text-[13px] leading-5 text-liff-sub">この日は予約を受け付けていません。ほかの日を選んでください。</p>
      ) : (
        <p className="text-[13px] leading-5 text-liff-sub">この日は空いている時刻がありません。</p>
      )}
      {note && <p className="sr-only">{note}</p>}
      </div>}
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}
