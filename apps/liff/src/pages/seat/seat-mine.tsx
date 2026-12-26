import FieldError from '../../components/ui/field-error.js';
import { restaurantReservationAllergyAnswer, type CustomerSeatWaitlist, type RestaurantCustomerBooking } from '@line-crm/shared';
import LoadingView, { InlineStatus } from '../../components/loading-view.js';
import Card from '../../components/ui/card.js';
import Badge from '../../components/ui/badge.js';
import Button from '../../components/ui/button/index.js';
import ActionGroup from '../../components/ui/action-group.js';
import {
  STATUS_LABEL,
  deadlineText,
  longDate,
  pastDeadline,
  zonedParts,
} from '../../lib/seat-reserve.js';
import { SEAT_UNCONFIRMED_TEXT } from '../../lib/seat-unconfirmed.js';

export function activeStoreWaitlists(
  waitlists: readonly CustomerSeatWaitlist[] | undefined,
  storeId: string | undefined,
  now: number,
): CustomerSeatWaitlist[] {
  if (!waitlists?.length) return [];
  return waitlists
    .filter((w) => {
      if (storeId && w.store_id !== storeId) return false;
      const startsMs = Date.parse(w.starts_at);
      if (!Number.isFinite(startsMs) || startsMs <= now) return false;
      if (w.status === 'waiting') return true;
      if (w.status === 'invited') {
        const expMs = w.hold_expires_at ? Date.parse(w.hold_expires_at) : NaN;
        return Number.isFinite(expMs) && expMs > now;
      }
      return false;
    })
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.created_at.localeCompare(b.created_at));
}

/**
 * 予約を変える・取り消す (絵なし。③の「予約を変える・取り消す」と LINE の案内から開く)。
 * これからの予約を早い順に並べ、締め切り前だけ「日時・人数を変える」「取り消す」を出す。
 * 予約の下には本人の有効な「空いたら知らせる」を並べ、0件のときは見出しごと出さない。
 */
export default function SeatMine({
  rows,
  allergyLabel,
  timeZone,
  cancelDeadlineMinutesBefore,
  loading = false,
  refreshFailed = false,
  notice = null,
  recheckingUnconfirmed = false,
  onRecheckUnconfirmed,
  error,
  onRetry,
  onChange,
  onCancel,
  storeId,
  storeName,
  waitlists,
  waitlistLoading = false,
  waitlistError = null,
  waitlistActionError = null,
  waitlistActionNotice = null,
  removingWaitlistId = null,
  now,
  onRetryWaitlist,
  onRemoveWaitlist,
  onOpenWaitlistOffer,
}: {
  rows: RestaurantCustomerBooking[];
  /** アレルギーを聞く店の欄名。予約の答えを1行で見せる（答えていなければ「未回答」）。 */
  allergyLabel?: string;
  timeZone: string;
  cancelDeadlineMinutesBefore: number;
  loading?: boolean;
  refreshFailed?: boolean;
  notice?: string | null;
  recheckingUnconfirmed?: boolean;
  onRecheckUnconfirmed?: () => void;
  error: string | null;
  onRetry?: () => void;
  onChange: (b: RestaurantCustomerBooking) => void;
  onCancel: (b: RestaurantCustomerBooking) => void;
  storeId?: string;
  storeName?: string;
  waitlists?: CustomerSeatWaitlist[];
  waitlistLoading?: boolean;
  waitlistError?: string | null;
  waitlistActionError?: string | null;
  waitlistActionNotice?: string | null;
  removingWaitlistId?: string | null;
  now?: number;
  onRetryWaitlist?: () => void;
  onRemoveWaitlist?: (w: CustomerSeatWaitlist) => void;
  onOpenWaitlistOffer?: (id: string, decline: boolean) => void;
}) {
  const currentNow = now ?? Date.now();
  const activeWaitlists = activeStoreWaitlists(waitlists, storeId, currentNow);
  const initialPageSkeleton = loading && rows.length === 0;
  const showWaitlistSection =
    activeWaitlists.length > 0 ||
    Boolean(waitlistError) ||
    Boolean(waitlistActionError) ||
    Boolean(waitlistActionNotice) ||
    (!initialPageSkeleton && waitlistLoading);

  return (
    <div className="space-y-3.5">
      <h2 className="text-xl font-bold text-ink">ご予約の変更・取り消し</h2>
      {!initialPageSkeleton && notice ? (
        <FieldError tone="notice">
          <p className="text-xs leading-[18px] text-ink [word-break:auto-phrase]">{notice}</p>
        </FieldError>
      ) : null}
      {!initialPageSkeleton && onRecheckUnconfirmed ? (
        <FieldError tone="notice">
          <p className="text-xs leading-[18px] text-ink [word-break:auto-phrase]">{SEAT_UNCONFIRMED_TEXT.unknown}</p>
          <Button
            variant="compact-secondary"
            busy={recheckingUnconfirmed}
            disabled={loading || recheckingUnconfirmed}
            onClick={onRecheckUnconfirmed}
          >
            {recheckingUnconfirmed ? '確かめています…' : 'もう一度確かめる'}
          </Button>
        </FieldError>
      ) : null}
      {initialPageSkeleton ? (
        <LoadingView label="ご予約を読み込んでいます" />
      ) : !loading && !error && rows.length === 0 ? (
        <p className="text-[13px] leading-6 text-liff-sub">これからのご予約はありません。</p>
      ) : null}
      {rows.map((b) => {
        const p = zonedParts(b.startsAt, timeZone);
        const cancelled = b.status === 'cancelled';
        const late = !cancelled && pastDeadline(b.startsAt, cancelDeadlineMinutesBefore);
        return (
          <section
            key={b.id}
            aria-label={`${longDate(p.date)}${p.hm}のご予約`}
          >
            <Card className="p-3.5">
            <p className="text-[15px] leading-6 font-bold text-ink">{`${longDate(p.date)}${p.hm}〜`}</p>
            <p className="text-[13px] leading-5 text-liff-sub">
              {`${b.guestCount}名・${STATUS_LABEL[b.status] ?? b.status}`}
            </p>
            {allergyLabel && b.status === 'confirmed' ? (() => {
              const text = `${allergyLabel}：${restaurantReservationAllergyAnswer(b).text ?? '未回答'}`;
              // 食べ物の安全に関わるので省略しない（折り返して全部見せる）。
              return <p className="break-words text-xs leading-[18px] text-liff-sub [word-break:auto-phrase]">{text}</p>;
            })() : null}
            {cancelled ? null : late ? (
              <p className="mt-2 text-[13px] leading-6 text-liff-sub">
                取り消し・変更の締め切りを過ぎました。お店へ直接ご連絡ください。
              </p>
            ) : (
              <>
                <p className="mt-1 text-xs leading-[18px] text-liff-sub">
                  {`取り消し・変更は${deadlineText(b.startsAt, cancelDeadlineMinutesBefore, timeZone)} まで`}
                </p>
                <div className="mt-3"><ActionGroup equalWidth>
                  {b.status === 'confirmed' && (
                    <Button variant="card-action" onClick={() => onChange(b)}>
                      日時・人数を変える
                    </Button>
                  )}
                  <Button variant="card-danger" onClick={() => onCancel(b)}>
                    取り消す
                  </Button>
                </ActionGroup></div>
              </>
            )}
            </Card>
          </section>
        );
      })}
      {!error && refreshFailed && (
        <FieldError tone="notice">
          <p className="text-xs leading-[18px] text-liff-sub">最新の一覧を読み込めませんでした。</p>
          {onRetry && (
            <Button variant="compact-secondary" busy={loading} onClick={onRetry}>
              {loading ? '読み込んでいます…' : 'もう一度読み込む'}
            </Button>
          )}
        </FieldError>
      )}
      {error && (
        <div className="space-y-2.5">
          <p role="alert" className="text-[13px] leading-6 text-danger">
            {error}
          </p>
          {onRetry && (
            <Button variant="secondary" busy={loading} onClick={onRetry}>
              {loading ? '読み込んでいます…' : 'もう一度読み込む'}
            </Button>
          )}
        </div>
      )}

      {showWaitlistSection && (
        <section aria-labelledby="seat-mine-waitlist-heading" className="space-y-3 pt-2">
          <h3 id="seat-mine-waitlist-heading" className="text-base font-bold text-ink">
            空いたら知らせる
          </h3>
          {waitlistActionNotice ? (
            <FieldError tone="notice">
              <p className="text-xs leading-[18px] text-ink">{waitlistActionNotice}</p>
            </FieldError>
          ) : null}
          {waitlistActionError ? <FieldError>{waitlistActionError}</FieldError> : null}
          {waitlistLoading && activeWaitlists.length === 0 && !waitlistError ? (
            <InlineStatus>空いたら知らせるの登録を読み込んでいます…</InlineStatus>
          ) : null}
          {activeWaitlists.map((w) => {
            const p = zonedParts(w.starts_at, timeZone);
            const isInvited =
              w.status === 'invited' &&
              Boolean(w.hold_expires_at) &&
              Date.parse(w.hold_expires_at!) > currentNow;
            const expireHm = isInvited ? zonedParts(w.hold_expires_at!, timeZone).hm : '';
            const labelStore = w.store_name || storeName || '';
            return (
              <section key={w.id} aria-label={`${longDate(p.date)}${p.hm}の空いたら知らせる`}>
                <Card className="space-y-3 p-3.5">
                  <div className="space-y-1.5">
                    <div className="space-y-0.5">
                      <p className="truncate text-[15px] leading-6 font-bold whitespace-nowrap text-ink">{`${longDate(p.date)}${p.hm}〜`}</p>
                      <p
                        className="truncate text-[13px] leading-5 text-liff-sub"
                        title={`${w.guest_count}名${labelStore ? `・${labelStore}` : ''}`}
                      >
                        {`${w.guest_count}名${labelStore ? `・${labelStore}` : ''}`}
                      </p>
                    </div>
                    <div>
                      <Badge tone={isInvited ? 'pending' : 'neutral'} size="md">
                        {isInvited ? `空きが出ました ${expireHm}まで` : '待っています'}
                      </Badge>
                    </div>
                  </div>
                  <ActionGroup equalWidth>
                    {isInvited ? (
                      <>
                        <Button
                          variant="primary"
                          disabled={Boolean(removingWaitlistId)}
                          onClick={() => onOpenWaitlistOffer?.(w.id, false)}
                        >
                          予約する
                        </Button>
                        <Button
                          variant="card-action"
                          disabled={Boolean(removingWaitlistId)}
                          onClick={() => onOpenWaitlistOffer?.(w.id, true)}
                        >
                          見送る
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="card-danger"
                        disabled={Boolean(removingWaitlistId)}
                        onClick={() => onRemoveWaitlist?.(w)}
                      >
                        登録を外す
                      </Button>
                    )}
                  </ActionGroup>
                </Card>
              </section>
            );
          })}
          {waitlistError ? (
            <div className="space-y-2.5">
              <FieldError>{waitlistError}</FieldError>
              {onRetryWaitlist ? (
                <Button variant="secondary" busy={waitlistLoading} onClick={onRetryWaitlist}>
                  {waitlistLoading ? '読み込んでいます…' : 'もう一度読み込む'}
                </Button>
              ) : null}
            </div>
          ) : null}
        </section>
      )}
      <div className="pb-40" aria-hidden="true" />
    </div>
  );
}
