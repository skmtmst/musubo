import { useCustomerWords, useCustomerStyle } from './customer-style-scope.js';
import SeatBookingBlock from './seat-booking-block.js';
import { useEffect, useState } from 'react';
import { normalizeBookingValue, type FormBookingValue, type FormInputBlock } from '@line-crm/shared';
import { api, type MenuItem, type RoutedTarget, type StaffItem } from '../lib/api.js';
import { NoRoutedSlots, RoutedBanner } from './routed-booking.js';
import { addDays, formatWeekday, slotStartsAtIso, formatJstEventAt, jstToday } from '../lib/datetime.js';
import { logFailure } from '../lib/user-message.js';
import LoadErrorView from './load-error-view.js';
import Button from './ui/button/index.js';
import FieldError from './ui/field-error.js';
import MeetingModeChoices from './meeting-mode-choices.js';
import { BookingControls } from './forms/controls';

/** 予約欄の追加情報。既存の回答の日時・担当と同じ単位で保持する。 */
export function formMeetingMode(value: unknown): 'online' | 'in_person' | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const mode = (value as Record<string, unknown>).meetingMode;
  return mode === 'online' || mode === 'in_person' ? mode : null;
}

/**
 * 「予約を入れる」ブロック。メニューは店の指定、担当は指定か選ぶ、
 * 日にち→時刻の順に空き枠から選ぶ。選んだ枠は回答に入れ、送信後に
 * 予約の受け口で確保する（枠の再確認と重なり防止はそちらが担う）。
 */
export type RoutedState = { status: 'loading' } | { status: 'error'; retry: () => void } | { status: 'ready'; target: RoutedTarget };
export function BookingSlotPicker(props: {block:FormInputBlock;value:unknown;onChange:(next:FormBookingValue|'')=>void;/** 答えで行き先が決まるフォーム（B6）。 */ routed?:RoutedState;onRoutedEmpty?:(empty:boolean)=>void;courseRefresh?:number}) {
  return props.block.booking?.kind==='seats' ? <SeatBookingBlock {...props} /> : <PeopleBookingSlotPicker {...props} />;
}

function PeopleBookingSlotPicker({
  block,
  value,
  onChange,
  routed,
  onRoutedEmpty,
}: {
  block: FormInputBlock;
  value: unknown;
  onChange: (next: FormBookingValue | '') => void;
  routed?: RoutedState;
  onRoutedEmpty?: (empty: boolean) => void;
}) {
  const words = useCustomerWords();
  const style = useCustomerStyle();
  /* 答えで行き先が決まったら、フォームで決めたメニュー・担当より答えの行き先が先（担当は選ばせない）。 */
  const target = routed?.status === 'ready' ? routed.target : null;
  const routedPending = Boolean(routed && routed.status !== 'ready');
  const menuId = target?.menuId ?? block.booking?.menuId ?? '';
  const fixedStaffId = target ? target.staffId : block.booking?.staffId ?? null;
  const daysAhead = Math.min(60, Math.max(1, block.booking?.daysAhead ?? 14));
  const picked = normalizeBookingValue(value);
  const today = jstToday();
  const lastDay = addDays(today, daysAhead - 1);

  const [menu, setMenu] = useState<MenuItem | null>(null);
  const [staffList, setStaffList] = useState<StaffItem[]>([]);
  const [staffId, setStaffId] = useState<string>(fixedStaffId ?? '');
  const [byDate, setByDate] = useState<Record<string, Array<{ start: string; open: boolean; startUtc?: string }>>>({});
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [draftMode, setChosenMode] = useState<'online' | 'in_person' | null>(null);
  const chosenMode = formMeetingMode(value) ?? draftMode;
  const modeSetting = target?.meetingMode ?? menu?.meeting_mode;
  const meetingMode = modeSetting === 'customer_choice' ? chosenMode
    : modeSetting === 'online' || modeSetting === 'in_person' ? modeSetting : null;
  const missingMode = (style === 'consult' || modeSetting === 'customer_choice') && !meetingMode;

  // メニューと担当を読む。担当の指定が無いときは選べるように出す。
  useEffect(() => {
    if (routedPending) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    Promise.all([
      api.menus(),
      fixedStaffId ? Promise.resolve(null) : api.staffOf(menuId).catch(() => null),
    ])
      .then(([menus, staff]) => {
        if (cancelled || !menuId) return;
        setMenu(menus.menus.find((m) => m.id === menuId) ?? null);
        const list = staff?.staff ?? [];
        setStaffList(list);
        if (!fixedStaffId) setStaffId((prev) => prev || list[0]?.id || '');
      })
      .catch((e) => {
        if (cancelled) return;
        logFailure('form-booking-menu', e);
        setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [menuId, fixedStaffId, routedPending]);

  // 選べる期間の空きを28日ずつに割って読む（口の上限に収める）。
  useEffect(() => {
    if (routedPending) return;
    const activeStaff = fixedStaffId ?? staffId;
    if (!menuId || !activeStaff) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    const chunks: Array<[string, string]> = [];
    let head = today;
    while (head <= lastDay) {
      const tail = addDays(head, 27) <= lastDay ? addDays(head, 27) : lastDay;
      chunks.push([head, tail]);
      head = addDays(tail, 1);
    }
    Promise.all(chunks.map(([from, to]) => api.availability(menuId, activeStaff, from, to)))
      .then((results) => {
        if (cancelled) return;
        const merged: Record<string, Array<{ start: string; open: boolean; startUtc?: string }>> = {};
        for (const r of results) {
          for (const bucket of r.by_staff ?? []) {
            if (bucket.staff_id !== activeStaff) continue;
            for (const s of bucket.slots ?? []) {
              if (s.date < today || s.date > lastDay) continue;
              const open = !((s.remaining ?? 1) <= 0 || s.state === 'full' || s.state === 'closed');
              const list = (merged[s.date] ??= []);
              if (!list.some((t) => t.start === s.start)) {
                list.push({ start: s.start, open, ...(s.startUtc ? { startUtc: s.startUtc } : {}) });
              }
              else if (open) list.find((t) => t.start === s.start)!.open = true;
            }
          }
        }
        for (const d of Object.keys(merged)) {
          merged[d].sort((a, b) => (a.start < b.start ? -1 : 1));
        }
        setByDate(merged);
        setSelectedDate((prev) => {
          if (prev && merged[prev]?.some((t) => t.open)) return prev;
          return Object.keys(merged).sort().find((d) => merged[d].some((t) => t.open)) ?? null;
        });
      })
      .catch((e) => {
        if (cancelled) return;
        logFailure('form-booking-availability', e);
        setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [menuId, fixedStaffId, staffId, today, lastDay, routedPending]);

  const emptyRouted = Boolean(target) && !loading && !failed && !Object.values(byDate).some((l) => l.some((t) => t.open));
  useEffect(() => { onRoutedEmpty?.(emptyRouted); }, [emptyRouted]); // eslint-disable-line react-hooks/exhaustive-deps
  if (routed?.status === 'loading') return <p className="text-sm text-ink-faint">ご案内を準備しています…</p>;
  if (routed?.status === 'error') {
    return (
      <LoadErrorView compact message="ご案内を準備できませんでした。回答は保存されています。" onRetry={routed.retry} />
    );
  }
  if (!menuId) {
    return <p className="text-sm text-ink-secondary">{`予約のメニューが決まっていません。${words.contact}に確認してください。`}</p>;
  }
  if (loading && Object.keys(byDate).length === 0) {
    return <p className="text-sm text-ink-faint">空き枠を読み込んでいます…</p>;
  }
  if (failed && Object.keys(byDate).length === 0) {
    return <p className="text-sm text-ink-secondary">空き枠を読めませんでした。時間をおいて開き直してください。</p>;
  }

  // ★V8 ：枠のある日はすべて並べ、空きの無い日は灰色で押せなくする。
  const dates = routed ? Array.from({ length: 7 }, (_, i) => addDays(today, i)) : Object.keys(byDate).sort();
  const hasOpen = (d: string) => Boolean(byDate[d]?.some((t) => t.open));
  const daySlots = (selectedDate && byDate[selectedDate]) || [];

  return (
    <div className={`flex flex-col ${target ? 'gap-4' : 'gap-2'}`} data-design-node="g9osGN">
      {menu && !target && (
        <p className="text-xs leading-[18px] text-liff-sub">
          {menu.name}・{menu.duration_minutes}分
        </p>
      )}
      {target ? <RoutedBanner target={target} /> : null}
      {modeSetting === 'customer_choice' ? <MeetingModeChoices name={`meeting-mode-${block.id}`} meetingMode={meetingMode} onChange={mode => {
        setChosenMode(mode);
        // 会い方を変えたときも、同じ日時の回答に結び付ける。
        if (picked) {
          const next = { ...picked, meetingMode: mode };
          onChange(next);
        }
      }} /> : style === 'consult' && !meetingMode ? <FieldError>会い方を読み込めませんでした。時間をおいて開き直してください。</FieldError>
        : meetingMode && !target && (style === 'consult' || meetingMode === 'online') ? <p className="text-xs text-liff-sub">会い方：{meetingMode === 'online' ? 'オンライン' : '対面'}</p> : null}
      {target && !emptyRouted ? <h2 className="pt-1 text-xl font-bold text-ink">日時を選んでください</h2> : null}
      {!target && !fixedStaffId && staffList.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {staffList.map((s) => (
            <Button variant="chip" selected={staffId === s.id}
              key={s.id}
              type="button"
              onClick={() => {
                // 担当を変えたら前の枠は捨てる（別の担当の枠で送らない）。
                if (picked && picked.staffId !== s.id) onChange('');
                setStaffId(s.id);
              }}
              aria-pressed={staffId === s.id}
            >
              {s.display_name}
            </Button>
          ))}
        </div>
      )}
      {emptyRouted ? null : <div className={target ? 'rounded-(--liff-radius-lg) border border-liff-line p-3.5' : undefined}><BookingControls
        days={dates.map((d) => ({ date: d, weekday: formatWeekday(d), day: Number(d.slice(8, 10)), open: hasOpen(d) }))}
        selectedDate={selectedDate ?? ''}
        onDate={setSelectedDate}
        times={selectedDate ? daySlots.map((t) => ({ start: t.start, open: t.open && !missingMode, selected: picked?.startsAt === slotStartsAtIso({ date: selectedDate, start: t.start, startUtc: t.startUtc }) })) : []}
        onTime={(start) => {
          const t = daySlots.find((slot) => slot.start === start);
          if (!t || !t.open || !selectedDate || missingMode) return;
          const startsAt = slotStartsAtIso({ date: selectedDate, start: t.start, startUtc: t.startUtc });
          const next = { menuId, staffId: fixedStaffId ?? staffId, startsAt, ...(meetingMode ? { meetingMode } : {}) };
          onChange(picked?.startsAt === startsAt ? '' : next);
        }}
      />{target ? <p className="mt-2 text-xs text-liff-sub">灰色の日は空きがありません</p> : null}</div>}
      {!dates.some(hasOpen) && (target
        ? <NoRoutedSlots target={target} days={daysAhead} />
        : <p className="text-sm text-ink-secondary">選べる期間に空きがありません。期間を変えてください。</p>)}
      {picked && (
        <p className="text-xs font-bold text-liff-primary">
          {formatJstEventAt(picked.startsAt)}〜 を選んでいます
        </p>
      )}
    </div>
  );
}
