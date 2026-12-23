import FieldError from '../../components/ui/field-error.js';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import LoadingView from '../../components/loading-view.js';
import Button from '../../components/ui/button/index.js';
import ActionGroup from '../../components/ui/action-group.js';
import {
  STATUS_LABEL,
  deadlineText,
  longDate,
  pastDeadline,
  zonedParts,
} from '../../lib/seat-reserve.js';

/**
 * 予約を変える・取り消す (絵なし。③の「予約を変える・取り消す」と LINE の案内から開く)。
 * これからの予約を早い順に並べ、締め切り前だけ「日時・人数を変える」「取り消す」を出す。
 * 締め切りを過ぎたものはボタンを置かず、お店への連絡を案内する。
 */
export default function SeatMine({
  rows,
  timeZone,
  cancelDeadlineMinutesBefore,
  loading = false,
  refreshFailed = false,
  error,
  onRetry,
  onChange,
  onCancel,
}: {
  rows: RestaurantCustomerBooking[];
  timeZone: string;
  cancelDeadlineMinutesBefore: number;
  loading?: boolean;
  refreshFailed?: boolean;
  error: string | null;
  onRetry?: () => void;
  onChange: (b: RestaurantCustomerBooking) => void;
  onCancel: (b: RestaurantCustomerBooking) => void;
}) {
  return (
    <div className="space-y-3.5">
      <h2 className="text-xl font-bold text-ink">ご予約の変更・取り消し</h2>
      {loading && rows.length === 0 ? (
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
            className="rounded-(--liff-radius-lg) bg-canvas p-3.5 outline outline-1 -outline-offset-1 outline-liff-line"
          >
            <p className="text-[15px] leading-6 font-bold text-ink">{`${longDate(p.date)}${p.hm}〜`}</p>
            <p className="text-[13px] leading-5 text-liff-sub">
              {`${b.guestCount}名・${STATUS_LABEL[b.status] ?? b.status}`}
            </p>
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
      <div className="pb-40" aria-hidden="true" />
    </div>
  );
}
