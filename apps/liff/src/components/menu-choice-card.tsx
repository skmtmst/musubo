import { useState } from 'react';
import Button from './ui/button/index.js';
import Icon from './ui/icon.js';

/**
 * 予約で1つを選ぶ写真のカード（サロンのメニュー・飲食のコース）。押すと選ばれるだけで、進むのは下の操作の帯。
 * 選んだカードは緑枠＋薄い緑の地＋緑のチェック。写真が無い・読めないときは写真の枠を出さず、そのまま選べる。
 * (撮影: ボタン名に名前をそのまま出す。qa-shots.mjs が名前で押す)
 */
export default function MenuChoiceCard({
  name,
  description,
  photoUrl,
  durationMinutes,
  priceText,
  selected,
  disabled,
  onSelect,
}: {
  name: string;
  description?: string | null;
  photoUrl?: string | null;
  /** 分からないときは null（所要時間を推測して出さない）。 */
  durationMinutes?: number | null;
  priceText?: string | null;
  selected: boolean;
  /** 送信中など、選び直させない間だけ押せない形にする。 */
  disabled?: boolean;
  onSelect: () => void;
}) {
  // 読めなかった写真だけ外す。新しい URL が来たら、その URL でもう一度出す。
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const photo = photoUrl && photoUrl !== failedPhoto ? photoUrl : null;
  const hasMinutes = typeof durationMinutes === 'number';
  const hasPrice = typeof priceText === 'string';
  return (
    <Button variant="option" selected={selected}
      type="button"
      disabled={disabled}
      onClick={onSelect}
      aria-pressed={selected}
    >
      {photo ? <img src={photo} alt="" className="h-14 w-14 shrink-0 rounded-[10px] object-cover" onError={() => setFailedPhoto(photo)} /> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] leading-[22px] font-bold text-ink" title={name}>
          {name}
        </span>
        {description ? <span
          className="mt-[3px] block truncate text-[11.5px] leading-[17px] text-liff-sub"
          title={description}
        >
          {description}
        </span> : null}
        {hasMinutes || hasPrice ? <span className="mt-[3px] block text-xs">
          {hasMinutes ? <span className="font-semibold text-ink">{durationMinutes}分</span> : null}
          {hasPrice ? <span className={`${hasMinutes ? 'ml-2 ' : ''}font-bold text-liff-primary`}>{priceText}</span> : null}
        </span> : null}
      </span>
      {selected ? (
        <Icon name="circle-check" className="h-[22px] w-[22px] shrink-0 text-liff-primary" />
      ) : (
        <Icon name="chevron-right" className="h-[18px] w-[18px] shrink-0 text-liff-idle" />
      )}
    </Button>
  );
}
