import Card from '../../components/ui/card.js';
import { FormTextControl, TextInput, FieldLabel, FieldCount } from '../../components/forms/controls.js';
import Button from '../../components/ui/button/index.js';
import { useEffect, useState } from 'react';
import PrivacyNote from '../../components/ui/privacy-note.js';
import { changeRule, courseTotalText, remainingText, stayText, zonedParts } from '../../lib/seat-reserve.js';
import { jstDate, withHonorific,defaultRestaurantReservationForm,restaurantReservationAllergyAnswer,type RestaurantReservationForm,type RestaurantReservationAllergy } from '@line-crm/shared'
import AllergyField from '../../components/allergy-choices.js';
import type { AllergyDraft } from '../../lib/allergy-choice.js';


/**
 * 確認 (V8・最後の段)。お店・日時・人数・お席・お名前・電話の箱、ご要望、取り消しの決まり、仮押さえの残り時間。
 * 確定のボタンは下の操作の帯 (呼ぶ側) に置く。仮押さえの時間が切れたら onExpired を呼ぶ。
 *
 * ご要望（任意・200字）と電話（任意）は、確定の口へ送る。お席は割り当てた卓・空いている卓の種類。
 * 遅れたときの決まりは店の設定（無ければ LINE で知らせる案内）。変更（reschedule）は前の予約の値を見せるだけ。
 */
export default function SeatConfirm({
  timeZone,
  storeName,
  courseName,
  coursePrice,
  customerName,
  definition=defaultRestaurantReservationForm(),onName,birthday='',onBirthday,allergy,allergyOptions=[],savedAllergy,onAllergy,allergyError=null,busy=false,
  startsAt,
  endsAt,
  guestCount,
  cancelDeadlineMinutesBefore,
  seat,
  late,
  note,
  phone,
  onNote,
  onPhone,
  holdExpiresAt,
  holdMinutes,
  timerHidden = false,
  reschedule,
  error,
  onBack,
  onExpired,
}: {
  timeZone: string;
  storeName: string;
  courseName?: string | null;
  /** コースの1名の料金（税込）。分からないときは合計を出さない。 */
  coursePrice?: number | null;
  customerName: string;
  definition?:RestaurantReservationForm;onName?:(value:string)=>void;birthday?:string;onBirthday?:(value:string)=>void;
  /** 新しい予約で選んでいるアレルギー。 */
  allergy?:AllergyDraft;
  /** お店の候補（管理画面と同じ一覧）。 */
  allergyOptions?:readonly string[];
  /** 変更のときに見せる、前の予約の答え（変えられない）。 */
  savedAllergy?:{allergies?:RestaurantReservationAllergy[]|null;allergyNote?:string|null};
  onAllergy?:(value:AllergyDraft)=>void;
  /** アレルギーの欄の直す所。 */
  allergyError?:string|null;
  /** 送っている間・受け付けたか確かめるまでは、どの欄も書き換えられない。 */
  busy?:boolean;
  startsAt: string;
  endsAt: string;
  guestCount: number;
  cancelDeadlineMinutesBefore: number;
  /** お席の言葉（「テーブル席（お店で決めます）」）。 */
  seat: string;
  /** 遅れたときの決まりの1文（句点なし）。 */
  late: string;
  note: string;
  phone: string;
  onNote: (value: string) => void;
  onPhone: (value: string) => void;
  /** 仮押さえの期限。変更 (reschedule) のときは仮押さえが無いので null。 */
  holdExpiresAt: string | null;
  /** お取りしている長さ (分)。 */
  holdMinutes: number;
  /** 残り時間の表示だけを隠す（受け付けたか分からない間。時間切れの知らせ onExpired は続ける）。 */
  timerHidden?: boolean;
  reschedule: boolean;
  error: string | null;
  /** 「← 時刻を選び直す」。下の帯は確定のボタンだけにする (板どおり)。 */
  onBack: () => void;
  onExpired: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!holdExpiresAt) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [holdExpiresAt]);
  const left = holdExpiresAt ? Date.parse(holdExpiresAt) - now : null;
  useEffect(() => {
    if (left !== null && left <= 0) onExpired();
  }, [left !== null && left <= 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const p = zonedParts(startsAt, timeZone);
  const total = courseTotalText(coursePrice, guestCount);
  const rows: Array<[string, string]> = [
    ...(reschedule?[[definition.fields.find(f=>f.id==='name')!.label,withHonorific(customerName,'さま',{space:true})] as [string,string]]:[]),
  ];

  const field=(id:string)=>definition.fields.find(item=>item.id===id)!;
  const birthdayField=definition.fields.find(item=>item.id==='birthday');
  return (
    <div className="space-y-3.5" data-design-node="B3oGt3">
      <h2 className="text-xl font-bold text-ink">内容を確かめてください</h2>
      <Card className="space-y-4 p-6">
        <h2 className="text-[15px] leading-[23px] font-bold text-ink">{reschedule ? 'この内容に変更します' : 'ご予約の内容'}</h2>
        <div className="space-y-2.5">
          {storeName.trim() ? <p className="break-words text-[13px] leading-5 font-semibold text-ink" title={storeName}>お店：{storeName}</p> : null}
          <p className="text-[13px] leading-5 font-semibold text-ink">{p.date.slice(5).replace('-','/')}（{new Intl.DateTimeFormat('ja-JP',{timeZone,weekday:'short'}).format(new Date(startsAt))}）{p.hm}・{guestCount}名</p>
          <p className="break-words text-xs leading-[18px] text-liff-sub" title={`コース：${courseName??'席のみ'}${stayText(startsAt,endsAt)}`}>コース：{courseName??'席のみ'}{stayText(startsAt,endsAt)}</p>
          {total ? <p className="text-[13px] leading-5 font-semibold text-ink">合計：{total}</p> : null}
          <p className="break-words text-xs leading-[18px] text-liff-sub">お席：{seat}</p>
        </div>
      </Card>
      <p className="text-[13px] leading-5 text-liff-sub">受け付けたら「受け付けました」と表示します。</p>
      <details open={definition.fields.some(field=>field.required&&['phone','allergy','note'].includes(field.id))||!reschedule}>
      <summary className="liff-hit cursor-pointer text-xs leading-[18px] text-liff-sub">連絡先・ご要望・予約の決まり</summary>
      <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2.5 rounded-(--liff-radius-lg) bg-canvas p-3.5 outline outline-1 -outline-offset-1 outline-liff-line">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="shrink-0 text-[13px] leading-5 text-liff-sub">{k}</dt>
            <dd className="min-w-0 flex-1 truncate text-[13px] leading-5 font-semibold text-ink" title={v}>
              {v}
            </dd>
          </div>
        ))}
        {!reschedule&&<div className="contents"><dt className="shrink-0 text-[13px] leading-5 text-liff-sub"><FieldLabel htmlFor="seat-name" required>{field('name').label}</FieldLabel></dt><dd className="min-w-0 flex-1"><TextInput id="seat-name" value={customerName} maxLength={100} required disabled={busy} onChange={e=>onName?.(e.target.value)} autoComplete="name" /></dd></div>}
        {field('phone').enabled&&<div className="contents">
          <dt className="shrink-0 text-[13px] leading-5 text-liff-sub">
            <FieldLabel htmlFor="seat-phone" required={field('phone').required}>{field('phone').label}</FieldLabel>
          </dt>
          <dd className="min-w-0 flex-1">
            {reschedule ? (
              <span className="block truncate text-[13px] leading-5 font-semibold text-ink">{phone || '—'}</span>
            ) : (
              <TextInput
                id="seat-phone"
                type="tel"
                required={field('phone').required}
                inputMode="tel"
                autoComplete="tel"
                maxLength={50}
                value={phone}
                disabled={busy}
                onChange={(e) => onPhone(e.target.value)}
                placeholder="お店からの連絡用"
              />
            )}
            {!reschedule && <FieldCount value={phone} max={50} />}
          </dd>
        </div>}
        {!reschedule&&birthdayField?.enabled&&<div className="contents">
          <dt className="shrink-0 text-[13px] leading-5 text-liff-sub">
            <FieldLabel htmlFor="seat-birthday" required={birthdayField.required}>{birthdayField.label}</FieldLabel>
          </dt>
          <dd className="min-w-0 flex-1">
            <FormTextControl
              id="seat-birthday"
              block={{ id: 'seat-birthday', kind: 'input', type: 'date', name: 'birthday', label: birthdayField.label }}
              required={birthdayField.required}
              max={jstDate()}
              autoComplete="bday"
              value={birthday}
              disabled={busy}
              onChange={(value) => onBirthday?.(value)}
            />
          </dd>
        </div>}
        {field('allergy').enabled&&<div className="contents"><dt className="shrink-0 text-[13px] leading-5 text-liff-sub [&>div]:flex-wrap [&_label]:whitespace-nowrap">{reschedule?field('allergy').label:<FieldLabel htmlFor="seat-allergy" required={field('allergy').required}>{field('allergy').label}</FieldLabel>}</dt><dd className="min-w-0 flex-1">{reschedule||!allergy
          ? <span className="block break-words text-[13px] leading-5 font-semibold text-ink">{restaurantReservationAllergyAnswer(savedAllergy??{}).text??'未回答'}</span>
          : <AllergyField id="seat-allergy" required={field('allergy').required} options={allergyOptions} value={allergy} onChange={next=>onAllergy?.(next)} disabled={busy} error={allergyError} />}</dd></div>}
      </dl>
      {field('note').enabled&&<div className="mt-3.5 flex flex-col gap-1.5">
        <FieldLabel htmlFor="seat-note" required={field('note').required}>{field('note').label}</FieldLabel>
        {reschedule ? (
          <p className="flex h-9 items-center truncate rounded-(--liff-radius) bg-canvas px-3 text-sm text-ink outline outline-1 -outline-offset-1 outline-liff-line-strong">
            {note || 'なし'}
          </p>
        ) : (
          <TextInput
            id="seat-note"
            required={field('note').required}
            type="text"
            maxLength={200}
            value={note}
            disabled={busy}
            onChange={(e) => onNote(e.target.value)}
            placeholder="例：記念日です・ベビーカーで行きます"
          />
        )}
        {!reschedule && <FieldCount value={note} max={200} />}
      </div>}
      <ul className="mt-3.5 flex flex-col gap-1 rounded-(--liff-radius) bg-liff-off-bg p-3 text-xs leading-[18px] text-liff-sub">
        <li>{`・${changeRule(startsAt, cancelDeadlineMinutesBefore, timeZone, now)}`}</li>
        <li>{`・${late}`}</li>
      </ul>
      </details>
      {left !== null && !timerHidden && (
        <p className="text-xs leading-[18px] text-liff-wait-ink" role="timer" aria-live="off">
          {left > 0
            ? `この時刻を ${holdMinutes}分 お取りしています（残り ${remainingText(left)}）`
            : 'お取りしていた時間が過ぎました。時刻を選び直してください。'}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[13px] leading-6 text-danger">
          {error}
        </p>
      )}
      <PrivacyNote />
      <div className="flex">
        <Button variant="text"
          type="button"
          onClick={onBack}
        >
          ← 時刻を選び直す
        </Button>
      </div>
      <div className="pb-40" aria-hidden="true" />
    </div>
  );
}
