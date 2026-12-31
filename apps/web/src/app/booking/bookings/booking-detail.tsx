import { knownValue } from '@/lib/known-value'
import { useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import { DelayedSkeleton, Skeleton } from '@/components/shared/skeleton'
import { bookingApi, type BookingAdminDetail, type BookingRequest } from '@/lib/api'
import { formatDateTime, formatTime, formatNumber } from '@/lib/format'
import type { AccountStyle } from '@line-crm/shared'
import { bookingWords } from '@/v8/booking-bookings/public/words/index'
import { BookingGapSections } from '@/v8/booking-gap/public/booking-gap-sections/index'
import { withHonorific } from '@line-crm/shared'
import { NOT_AVAILABLE } from '@/components/shared/not-connected'
import { salonChartBookingHref } from '@/v8/friend-detail/public/salon-chart-link/index'
import { bookedPriceLabel } from './detail/detail-model'

/*
 * ★V8-B 予約の詳細（`AjZhH`）。台帳の行から開く小窓。
 * 中身は引き出し（`TnDbq`）と同じ予約。差し替えるのは見た目だけ。
 * 卓・人数・アレルギーは予約のデータに無いので出さない。
 * 管理画面 の引き出しは残し、V8 の表示 のときだけ使う。
 */

/** 予約経路の言葉。台帳の絞り込み（`SOURCE_FILTERS`）と同じ語彙。 */
const SOURCE_LABEL: Record<string, string> = {
  liff: 'LINE',
  phone: '電話',
  counter: '店頭',
  operator: 'スタッフ入力',
  import: '取り込み',
}

/** 不正な日時が来たら Invalid Date を出さず「—」に逃がす。 */
function safeDateTime(iso: string): string {
  if (Number.isNaN(new Date(iso).getTime())) return '—'
  return formatDateTime(iso)
}

function safeTime(iso: string): string {
  if (Number.isNaN(new Date(iso).getTime())) return '—'
  return formatTime(iso)
}

export default function BookingDetailV8({
  booking: b,
  usageStyle,
  accountId,
  canOperate,
  onClose,
  onCancel,
  detailHref,
}: {
  usageStyle?: AccountStyle
  booking: BookingRequest
  accountId: string | null
  /** N-401: 閲覧のみの人には変更・取消の入口を出さない。 */
  canOperate: boolean
  onClose: () => void
  onCancel: () => void
  detailHref: string
}) {
  const [historySeq, setHistorySeq] = useState(0)
  /*
   * 予約の詳細（来店回数・予約した時の料金の形）は、どの店舗のどの予約を何回目に読んだかの鍵と一緒に持つ。
   * 同じ小窓のまま予約や店舗が切り替わっても、鍵が合わない結果は最初の描画から使わない。
   */
  const requestKey = accountId ? JSON.stringify([accountId, b.id, historySeq]) : null
  const [loaded, setLoaded] = useState<{ key: string; historyTotal: number | null; priceMode: string | null; failed: boolean } | null>(null)
  const current = loaded !== null && loaded.key === requestKey ? loaded : null
  const historyTotal = current && !current.failed ? current.historyTotal : null
  const historyError = current?.failed ?? false
  const historyLoading = Boolean(accountId) && historyTotal === null && !historyError
  /** 予約した時の料金の形。undefined＝まだ読んでいない、null＝写しが無い予約。 */
  const priceMode = current && !current.failed ? current.priceMode : undefined
  const words = bookingWords(usageStyle)
  /*
   * 0円で記録された予約は、料金の形（お問い合わせ・無料）を読むまで「¥0」と言い切らない。
   * 読めなかったときは「—」。金額のある予約は読み込みを待たずに金額を出す。
   */
  const priceUnknown = b.price_at_booking === 0 && priceMode === undefined
  const priceText = !priceUnknown
    ? bookedPriceLabel(b.price_at_booking, priceMode)
    : historyError || !accountId
      ? NOT_AVAILABLE
      : <DelayedSkeleton loading skeleton={<Skeleton width={40} />}>{NOT_AVAILABLE}</DelayedSkeleton>
  const name = b.friend_name ?? words.person

  useEffect(() => {
    if (!accountId || requestKey === null) return
    let active = true
    void bookingApi
      .getBooking(accountId, b.id)
      .then((response: { booking: BookingAdminDetail }) => {
        if (!active) return
        setLoaded({ key: requestKey, historyTotal: response.booking.historyTotal, priceMode: response.booking.menuSnapshot?.priceMode ?? null, failed: false })
      })
      .catch(() => {
        if (active) setLoaded({ key: requestKey, historyTotal: null, priceMode: null, failed: true })
      })
    return () => {
      active = false
    }
  }, [accountId, b.id, requestKey])

  return (
    <Dialog
      open
      designNode="AjZhH"
      title={`${withHonorific(name)}`}
      onCancel={onClose}
      footer={canOperate ? (
        <DialogActions>
              <Button variant="secondary" onClick={onCancel}>
                取り消す
              </Button>
              <Button variant="primary" href={detailHref}>
                変更する
              </Button>
        </DialogActions>
      ) : undefined}
    >
      {accountId ? <div className="mb-4 flex flex-col gap-4"><BookingGapSections accountId={accountId} bookingId={b.id} seriesId={(b as { series_id?: string | null }).series_id ?? null} customerName={name} menuName={b.menu_name} startsAt={b.starts_at} canOperate={canOperate} onChanged={() => setHistorySeq((n) => n + 1)} /></div> : null}
      <dl className="space-y-2 text-sm">
        <div>
          <dt className="text-ink-faint text-xs">日時</dt>
          <dd className="text-ink mt-0.5">
            {safeDateTime(b.starts_at)}〜{safeTime(b.ends_at)}・{words.staff} {b.staff_name}
          </dd>
        </div>
        <div>
          <dt className="text-ink-faint text-xs">{words.menu}</dt>
          <dd className="text-ink mt-0.5">
            {b.menu_name} <span className="tabular-nums">{priceText}</span> ・
            {knownValue(SOURCE_LABEL, b.source, b.source)}から
          </dd>
        </div>
        <div>
          <dt className="text-ink-faint text-xs">{usageStyle === 'consult' || usageStyle === 'lesson' || usageStyle === 'hotel' ? words.history : 'これまでの来店'}</dt>
          <dd className="text-ink mt-0.5" aria-busy={historyLoading}>
            {!accountId ? NOT_AVAILABLE : historyError ? (
              <>
                {words.history}を読み込めませんでした
                <button type="button" onClick={() => setHistorySeq((n) => n + 1)} className="text-action ml-2 font-medium underline">
                  もう一度読み込む
                </button>
              </>
            ) : (
              <DelayedSkeleton loading={historyLoading} skeleton={<Skeleton width={48} />}>
                {historyTotal === null ? null : `${formatNumber(historyTotal)}回`}
              </DelayedSkeleton>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-ink-faint text-xs">{`${words.person}からのご希望`}</dt>
          <dd className="text-ink mt-0.5">{b.customer_note ?? '記入なし'}</dd>
        </div>
        {usageStyle === 'salon' ? (
          <div>
            <dt className="text-ink-faint text-xs">カルテ</dt>
            <dd className="text-ink mt-0.5">
              {b.friend_id ? (
                <Button
                  variant="secondary"
                  size="compact"
                  href={salonChartBookingHref(b.friend_id, b.id)}
                >
                  この予約のカルテを開く
                </Button>
              ) : (
                <span className="text-ink-faint">LINEの友だちと紐づくとカルテを開けます</span>
              )}
            </dd>
          </div>
        ) : null}
      </dl>
    </Dialog>
  )
}
