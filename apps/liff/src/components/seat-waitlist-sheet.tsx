import { useEffect, useRef, useState } from 'react';
import type { CustomerSeatWaitlist, RestaurantCustomerSlot } from '@line-crm/shared';
import { api } from '../lib/api.js';
import {
  hasServicePeriodSplit,
  isSub30MinuteSlotGrid,
  longDate,
  slotServicePeriod,
  thinWaitlistSlotsTo30Minutes,
  zonedParts,
} from '../lib/seat-reserve.js';
import ActionGroup from './ui/action-group.js';
import Button from './ui/button/index.js';

const MAX_WAITLIST_ENTRIES = 3;

/** 満席の時刻をランチ・ディナーに分けて並べ、残り枠（最大3件）までまとめて登録・取り消しする窓（案C-3）。 */
export default function SeatWaitlistSheet({
  storeId,
  storeName,
  timeZone = 'Asia/Tokyo',
  date,
  slots,
  allDaySlots,
  guestCount,
  onClose,
}: {
  storeId: string;
  storeName: string;
  timeZone?: string;
  date: string;
  slots: readonly RestaurantCustomerSlot[];
  allDaySlots?: readonly RestaurantCustomerSlot[];
  guestCount: number;
  onClose: () => void;
}) {
  const [entries, setEntries] = useState<CustomerSeatWaitlist[] | undefined>();
  const [picked, setPicked] = useState<string[]>([]);
  const [showAllTimes, setShowAllTimes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [working, setWorking] = useState<'register' | string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const busy = useRef(false);

  useEffect(() => {
    let live = true;
    setEntries(undefined);
    setError(null);
    api
      .seatWaitlists()
      .then((result) => {
        if (
          !result ||
          !Array.isArray(result.waitlist) ||
          !result.waitlist.every(
            (row) => row && ['waiting', 'invited', 'converted', 'cancelled', 'finished'].includes(row.status),
          )
        ) {
          throw new Error('Invalid seat waitlist response');
        }
        if (!live) return;
        setEntries(result.waitlist);
      })
      .catch(() => {
        if (live) setError('待ちの情報を読み込めませんでした。もう一度お試しください。');
      });
    return () => {
      live = false;
    };
  }, [storeId, date, guestCount, attempt]);

  const activeEntries = (entries ?? []).filter((row) => row.status === 'waiting' || row.status === 'invited');
  const sameDayEntries = activeEntries
    .filter((row) => row.store_id === storeId && zonedParts(row.starts_at, timeZone).date === date)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const registeredEpochSet = new Set(
    sameDayEntries.filter((row) => row.guest_count === guestCount).map((row) => Date.parse(row.starts_at)),
  );
  const maxPick = Math.max(0, MAX_WAITLIST_ENTRIES - activeEntries.length);

  useEffect(() => {
    if (entries === undefined) return;
    setPicked((prev) =>
      prev.filter((startsAt) => !registeredEpochSet.has(Date.parse(startsAt))).slice(0, maxPick),
    );
  }, [entries, maxPick]); // eslint-disable-line react-hooks/exhaustive-deps

  const candidateSlots = [...slots]
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .filter((s) => !registeredEpochSet.has(Date.parse(s.startsAt)));
  const basisSlots = allDaySlots && allDaySlots.length > 1 ? allDaySlots : slots;
  const isFifteenMin = isSub30MinuteSlotGrid(basisSlots, timeZone);
  const split = hasServicePeriodSplit(candidateSlots);
  const keepSet = new Set(picked);

  const lunchCandidates = split ? candidateSlots.filter((s) => slotServicePeriod(s) === 'lunch') : [];
  const dinnerCandidates = split ? candidateSlots.filter((s) => slotServicePeriod(s) !== 'lunch') : [];
  const visibleLunch =
    isFifteenMin && !showAllTimes ? thinWaitlistSlotsTo30Minutes(lunchCandidates, timeZone, keepSet) : lunchCandidates;
  const visibleDinner =
    isFifteenMin && !showAllTimes ? thinWaitlistSlotsTo30Minutes(dinnerCandidates, timeZone, keepSet) : dinnerCandidates;
  const visibleSingle =
    !split && isFifteenMin && !showAllTimes
      ? thinWaitlistSlotsTo30Minutes(candidateSlots, timeZone, keepSet)
      : candidateSlots;
  const visibleCount = split ? visibleLunch.length + visibleDinner.length : visibleSingle.length;
  const hasHiddenTimes = isFifteenMin && !showAllTimes && visibleCount < candidateSlots.length;

  function toggleSlot(startsAt: string) {
    if (busy.current || entries === undefined) return;
    setMessage(null);
    setError(null);
    setPicked((prev) => {
      if (prev.includes(startsAt)) return prev.filter((x) => x !== startsAt);
      if (prev.length >= maxPick) return prev;
      return [...prev, startsAt].sort();
    });
  }

  function registerFailureReason(cause: unknown): { code: string | undefined; reason: string } {
    const code = (cause as { body?: { error?: string } })?.body?.error;
    const reason =
      code === 'waitlist_disabled'
        ? 'この店では空いたら知らせるを使っていません'
        : code === 'waitlist_limit'
          ? '同時に登録できる3件に達しました'
          : code === 'registration_closed'
            ? '開始1時間前を過ぎたため受付を締めました'
            : code === 'slot_not_full'
              ? '空きが出たためそのまま予約できます'
              : '通信を確認してもう一度お試しください';
    return { code, reason };
  }

  async function registerPicked() {
    if (busy.current || entries === undefined || picked.length === 0) return;
    busy.current = true;
    setWorking('register');
    setError(null);
    setMessage(null);
    const targets = [...picked].sort();
    const added: CustomerSeatWaitlist[] = [];
    const succeededHms: string[] = [];
    const failures: Array<{ startsAt: string; hm: string; reason: string }> = [];
    let invalidResponse = false;
    try {
      for (let i = 0; i < targets.length; i++) {
        const startsAt = targets[i]!;
        const hm = zonedParts(startsAt, timeZone).hm;
        try {
          const result = await api.registerSeatWaitlist({
            store_id: storeId,
            starts_at: startsAt,
            guest_count: guestCount,
          });
          if (!result || typeof result.id !== 'string' || !result.id.trim()) {
            invalidResponse = true;
            failures.push({ startsAt, hm, reason: '登録結果を確認できませんでした' });
            continue;
          }
          added.push({
            id: result.id,
            store_id: storeId,
            store_name: storeName,
            guest_count: guestCount,
            starts_at: startsAt,
            ends_at: startsAt,
            status: 'waiting',
            hold_expires_at: null,
            hold_minutes: 30,
            created_at: new Date().toISOString(),
          });
          succeededHms.push(hm);
        } catch (cause) {
          const { code, reason } = registerFailureReason(cause);
          failures.push({ startsAt, hm, reason });
          if (code === 'waitlist_disabled' || code === 'waitlist_limit') {
            for (let rest = i + 1; rest < targets.length; rest++) {
              const restStartsAt = targets[rest]!;
              failures.push({ startsAt: restStartsAt, hm: zonedParts(restStartsAt, timeZone).hm, reason });
            }
            break;
          }
        }
      }

      if (invalidResponse && added.length === 0) {
        setEntries(undefined);
        setError('登録結果を確認できませんでした。もう一度読み込んでください。');
        return;
      }

      if (added.length > 0) {
        setEntries((prev) => [...(prev ?? []), ...added]);
      }
      setPicked(failures.map((f) => f.startsAt));

      if (failures.length === 0) {
        setMessage('登録しました。空いたらLINEで知らせます。');
      } else {
        const donePart = succeededHms.length > 0 ? `${succeededHms.join('・')} は登録しました。` : '';
        const failedPart = failures.map((f) => `${f.hm} は登録できませんでした（${f.reason}）。`).join('');
        setError(`${donePart}${failedPart}`);
      }
    } finally {
      busy.current = false;
      setWorking(null);
    }
  }

  async function cancelEntry(entryId: string) {
    if (busy.current || entries === undefined) return;
    busy.current = true;
    setWorking(entryId);
    setError(null);
    setMessage(null);
    try {
      await api.cancelSeatWaitlist(entryId);
      setEntries((prev) => (prev ?? []).filter((row) => row.id !== entryId));
      setMessage('取り消しました。');
    } catch {
      setError('取り消せませんでした。もう一度お試しください。');
    } finally {
      busy.current = false;
      setWorking(null);
    }
  }

  function renderChips(list: readonly RestaurantCustomerSlot[]) {
    return (
      <div className="grid grid-cols-4 gap-2">
        {list.map((slot) => {
          const hm = zonedParts(slot.startsAt, timeZone).hm;
          const isSelected = picked.includes(slot.startsAt);
          const reachedMax = !isSelected && picked.length >= maxPick;
          return (
            <Button
              key={slot.startsAt}
              variant="time"
              aria-pressed={isSelected}
              selected={isSelected}
              unavailable={reachedMax}
              disabled={working !== null || reachedMax}
              onClick={() => toggleSlot(slot.startsAt)}
            >
              {hm}
            </Button>
          );
        })}
      </div>
    );
  }

  const checking = entries === undefined && !error;

  return (
    <div className="fixed inset-0 z-50 text-ink" role="dialog" aria-modal="true" aria-label="空いたら知らせる">
      <Button variant="overlay" aria-label="閉じる" onClick={() => { if (!working) onClose(); }} />
      <div className="absolute inset-x-0 bottom-0 mx-auto w-full max-w-md rounded-t-(--liff-radius-lg) bg-canvas p-4 pb-8">
        <h2 className="text-[15px] font-bold text-ink">空いたら知らせる</h2>
        <p className="mt-1 text-[13px] text-liff-sub">{`${storeName}・${longDate(date)}・${guestCount}名`}</p>

        {checking && (
          <div className="mt-3 space-y-2" role="status" aria-busy="true">
            <p className="text-[13px] text-liff-sub">読み込んでいます…</p>
            <div aria-hidden="true" className="liff-shimmer-bone h-5 w-48 max-w-full rounded bg-liff-chip" />
          </div>
        )}

        {message && <p className="mt-3 text-[13px] leading-5 text-ink" role="status">{message}</p>}

        {entries !== undefined && sameDayEntries.length > 0 && (
          <div className="mt-3 space-y-2">
            <p className="text-xs leading-[18px] font-semibold text-liff-sub">登録ずみの時刻</p>
            {sameDayEntries.map((entry) => {
              const isCancelling = working === entry.id;
              return (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-2 rounded-(--liff-radius) bg-liff-chip px-3 py-2"
                >
                  <span className="liff-num whitespace-nowrap text-[13px] font-semibold text-ink">
                    {`${zonedParts(entry.starts_at, timeZone).hm}（${entry.guest_count}名）`}
                  </span>
                  <Button
                    variant="restaurant-control"
                    className="shrink-0"
                    busy={isCancelling}
                    disabled={working !== null}
                    onClick={() => void cancelEntry(entry.id)}
                  >
                    {isCancelling ? '取り消しています…' : '取り消す'}
                  </Button>
                </div>
              );
            })}
          </div>
        )}

        {entries !== undefined && candidateSlots.length > 0 && maxPick > 0 && (
          <div className="mt-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs leading-[18px] text-liff-sub">
              <span>
                {activeEntries.length > 0
                  ? `知らせてほしい時刻（あと${maxPick}つまで・登録ずみ${activeEntries.length}件）`
                  : '知らせてほしい時刻（3つまで）'}
              </span>
              <span className="liff-num shrink-0 font-semibold text-ink">{`${picked.length} / ${maxPick}`}</span>
            </div>
            <div className="max-h-[44vh] space-y-3 overflow-y-auto pr-0.5">
              {split ? (
                <>
                  {visibleLunch.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs leading-[18px] font-semibold text-liff-sub">ランチ</p>
                      {renderChips(visibleLunch)}
                    </div>
                  )}
                  {visibleDinner.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-xs leading-[18px] font-semibold text-liff-sub">ディナー</p>
                      {renderChips(visibleDinner)}
                    </div>
                  )}
                </>
              ) : (
                renderChips(visibleSingle)
              )}
            </div>
            {hasHiddenTimes && (
              <div className="flex justify-end">
                <Button
                  variant="text-action"
                  className="min-h-8 px-2 text-xs"
                  onClick={() => setShowAllTimes(true)}
                >
                  すべての時刻を見る
                </Button>
              </div>
            )}
          </div>
        )}

        {entries !== undefined && maxPick === 0 && (
          <p className="mt-3 text-[13px] leading-5 text-liff-sub">
            待ちは同時に3件までです。新しく登録するには、登録ずみの時刻を取り消してください。
          </p>
        )}

        {error && <p className="mt-3 text-[13px] text-danger" role="alert">{error}</p>}

        <div className="mt-4">
          <ActionGroup>
            {error && entries === undefined ? (
              <Button onClick={() => setAttempt((n) => n + 1)}>もう一度</Button>
            ) : checking ? (
              <Button busy variant="primary">確認しています…</Button>
            ) : maxPick > 0 && candidateSlots.length > 0 ? (
              <Button
                busy={working === 'register'}
                disabled={working !== null || picked.length === 0}
                variant="primary"
                onClick={() => void registerPicked()}
              >
                {working === 'register'
                  ? '登録しています…'
                  : picked.length > 0
                    ? `${picked.length}件を登録する`
                    : '時刻を選んでください'}
              </Button>
            ) : null}
            <Button variant="secondary" disabled={working !== null} onClick={onClose}>閉じる</Button>
          </ActionGroup>
        </div>

        <p className="mt-3 text-[11.5px] leading-[18px] text-liff-sub">
          空いたらLINEでお知らせします。先着順（同時に3件まで・開始1時間前締切）・案内後30分はあなただけが予約できます。
        </p>
      </div>
    </div>
  );
}
