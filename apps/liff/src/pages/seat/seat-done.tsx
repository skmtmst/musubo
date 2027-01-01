import { restaurantReservationAllergyAnswer, type RestaurantCustomerBooking } from '@line-crm/shared';
import StatusView from '../../components/ui/status-view.js';
import CompletionPanel from '../../components/ui/completion-panel.js';
import Card from '../../components/ui/card.js';
import { STATUS_LABEL, changeRule, courseTotalText, longDate, zonedParts } from '../../lib/seat-reserve.js';

/**
 * ③ 受け付けました。予約内容と店名を表示する。
 * 下の帯 (LINEに戻る・予約を変更する・取り消す) は呼ぶ側が置く。
 */
export default function SeatDone({
  booking,
  coursePrice,
  storeName,
  timeZone,
  cancelDeadlineMinutesBefore,
  changed,completionMessage,allergyLabel,notice,
}: {
  booking: RestaurantCustomerBooking;
  /** コースの1名の料金（税込）。分からないときは合計を出さない。 */
  coursePrice?: number | null;
  storeName: string;
  timeZone: string;
  cancelDeadlineMinutesBefore: number;
  /** 変更のあと。題を「変更しました」にする。 */
  changed: boolean;
  completionMessage?:string;
  /** アレルギーを聞く店の欄名。聞かない店は出さない。 */
  allergyLabel?:string;
  /** 受け付け済みの予約に、あとから変えた内容が届かなかったときの知らせ。 */
  notice?:string|null;
}) {
  if (!Object.hasOwn(STATUS_LABEL, booking.status) || !Number.isFinite(Date.parse(booking.startsAt))) {
    return <CompletionPanel designNode="kxmnZ">
      <StatusView icon="calendar" tone="wait" large title="予約の状態を確認してください" body="予約の内容を確認できませんでした。お店へお問い合わせください。" />
    </CompletionPanel>;
  }
  const p = zonedParts(booking.startsAt, timeZone);
  const total = booking.courseName ? courseTotalText(coursePrice, booking.guestCount) : null;
  const rows: Array<{ label: string; value: string; wrap?: boolean }> = [
    { label: '日時', value: `${longDate(p.date)}${p.hm}〜` },
    { label: '人数', value: `${booking.guestCount}名` },
    ...(booking.courseName ? [{ label: 'コース', value: booking.courseName }] : []),
    ...(total ? [{ label: '合計', value: total }] : []),
    ...(allergyLabel ? [{ label: allergyLabel, value: restaurantReservationAllergyAnswer(booking).text ?? '未回答', wrap: true }] : []),
    { label: 'お店', value: storeName },
    { label: '状態', value: booking.status === 'confirmed' ? '確定' : STATUS_LABEL[booking.status] ?? booking.status },
  ];
  return (
    <CompletionPanel designNode="kxmnZ">
      <StatusView
        icon="check"
        tone="success"
        large
        title={changed ? 'ご予約を変更しました' : 'ご予約を受け付けました'}
        body={`${!changed&&completionMessage?completionMessage:'ご予約の内容をご確認ください。'}\n${changeRule(booking.startsAt, cancelDeadlineMinutesBefore, timeZone)}。`}
      />
      {notice ? <p role="status" className="text-[13px] leading-6 text-liff-wait-ink">{notice}</p> : null}
      <Card className="px-3.5 py-1">
      <dl>
        {rows.map(({ label, value, wrap }) => (
          <div key={label} className="flex items-start gap-2 py-2.5">
            <dt className="w-18 shrink-0 text-xs leading-[17px] text-liff-sub">{label}</dt>
            <dd className={`min-w-0 flex-1 ${wrap ? 'break-words [word-break:auto-phrase]' : 'truncate'} text-[15px] leading-[22px] font-bold text-ink`} title={value}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      </Card>
    </CompletionPanel>
  );
}
