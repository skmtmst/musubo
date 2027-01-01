import { useId, useState, type ReactNode } from 'react';
import Button from './ui/button/index.js';
import Icon from './ui/icon.js';
import styles from './menu-choice-card.module.css';

/**
 * 予約で1つを選ぶ写真のカード（サロンのメニュー・飲食のコース）。押すと選ばれるだけで、進むのは下の操作の帯。
 * (撮影: ボタン名に名前をそのまま出す。qa-shots.mjs が名前で押す)
 *
 * appearance="menu"（既定・サロン）：写真が無い・読めないときは写真の枠を出さない。名前の表示は1行（全文は title）、
 *   時間と料金、選んだ印はチェック。
 * appearance="course"（飲食のコース）：左に写真（無い・読めないときは同じ大きさの「写真なし」の箱）、
 *   名前の表示は2行まで（全文は title）、その下に「120分・3,500円（税込・1名）」（狭い画面は料金を次の行へ送り、省かない）、右に丸（選ぶと中に点）。
 */
export default function MenuChoiceCard({
  appearance = 'menu',
  name,
  description,
  photoUrl,
  durationMinutes,
  priceText,
  selected,
  disabled,
  onSelect,
  onShowDetail,
}: {
  appearance?: 'menu' | 'course';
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
  /** 渡した時だけ「詳しく見る」を出す（appearance="course"）。選ぶボタンとは別に押せる。 */
  onShowDetail?: () => void;
}) {
  // 読めなかった写真だけ外す。新しい URL が来たら、その URL でもう一度出す。
  const nameId = useId();
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const photo = photoUrl && photoUrl !== failedPhoto ? photoUrl : null;
  const hasMinutes = typeof durationMinutes === 'number';
  const hasPrice = typeof priceText === 'string';
  if (appearance === 'course') {
    const option = (
      <Button variant="course-option" selected={selected}
        type="button"
        disabled={disabled}
        onClick={onSelect}
        aria-pressed={selected}
      >
        <span data-choice-media="" className={styles.media}>
          {photo
            ? <img src={photo} alt="" className={styles.photo} onError={() => setFailedPhoto(photo)} />
            : <span aria-hidden="true">写真なし</span>}
        </span>
        <span className="min-w-0 flex-1">
          <span id={onShowDetail ? nameId : undefined} data-choice-name="" className={styles.name} title={name}>{name}</span>
          {hasMinutes || hasPrice ? <span data-choice-meta="" className={styles.meta}>
            {hasMinutes ? <span className={styles.metaPart}>{durationMinutes}分{hasPrice ? '・' : ''}</span> : null}
            {hasPrice ? <span className={styles.metaPart}>{priceText}</span> : null}
          </span> : null}
          {onShowDetail ? <span aria-hidden="true" className={styles.detailSpace} /> : null}
        </span>
        <span data-choice-indicator="" aria-hidden="true" className={styles.radio} data-selected={selected || undefined} />
      </Button>
    );
    if (!onShowDetail) return option;
    return (
      <div className={styles.withDetail}>
        {option}
        <Button variant="text" className={`absolute ${styles.detailButton}`} aria-haspopup="dialog" aria-describedby={nameId}
          disabled={disabled} onClick={onShowDetail}>
          詳しく見る<Icon name="chevron-right" className="h-4 w-4" />
        </Button>
      </div>
    );
  }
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
        <span aria-hidden="true" className={styles.radio} />
      )}
    </Button>
  );
}

/** 写真のカードを縦に並べる。同じ一覧の行は、写真の有無・名前の行数・選択に関係なく一番高い行の高さにそろえる。 */
export function MenuChoiceCardList({ label, children }: { label?: string; children: ReactNode }) {
  return <ul className={styles.list} aria-label={label}>{children}</ul>;
}
