import { allergyTextLength } from '@line-crm/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { ChoiceInput, FieldCount, FormChoiceRow, FormPickerButton, TextInput } from './forms/controls.js';
import ConfirmDialog from './ui/confirm-dialog.js';
import { ALLERGY_NONE, ALLERGY_NONE_LABEL, ALLERGY_OTHER_LABEL, ALLERGY_OTHER_MAX, allergyDraftItems, allergyPayload, allergyRows, toggleAllergyChoice, type AllergyDraft } from '../lib/allergy-choice.js';

const HINT = '複数選べます。ない方は「アレルギーなし」を選んでください';

/**
 * アレルギーの欄（お客さまの画面）。フォームには押す欄だけを置き、押すと下の窓で選ぶ。
 * 窓では「なし」・お店の候補・「そのほか（自由に書く）」をいくつでも選べ、［決定］の時だけフォームへ反映する。
 * 閉じる・外側・端末の戻るは、開く前の選択に戻す。選び方の決まりと送る形は lib/allergy-choice.ts。
 */
export default function AllergyField({ id, required = false, options, value, onChange, disabled = false, error = null }: {
  /** 押す欄の id（左の項目名の label から結ぶ）。 */
  id: string;
  required?: boolean;
  /** お店の候補（管理画面・友だち情報と同じ一覧）。 */
  options: readonly string[];
  value: AllergyDraft;
  onChange: (next: AllergyDraft) => void;
  disabled?: boolean;
  /** 予約するを押した時の直す所（必須で未回答など）。押す欄を赤い枠にし、下に出す。 */
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const errorId = useId();
  const items = allergyDraftItems(value);
  return (
    <div className="flex flex-col gap-1.5" data-allergy-field>
      <FormPickerButton
        id={id}
        value={items}
        placeholder="選んでください"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        disabled={disabled}
        onClick={() => setOpen(true)}
      />
      {/* この欄の直す所は、ここだけに出す（画面の下には重ねない）。 */}
      {error ? <p id={errorId} role="alert" className="text-[13px] leading-5 text-danger [word-break:auto-phrase]">{error}</p> : null}
      {open ? <AllergySheet options={options} initial={value} onClose={() => setOpen(false)} onDecide={next => { onChange(next); setOpen(false); }} /> : null}
    </div>
  );
}

/** 端末の戻るで窓だけを閉じる（予約の段は戻さない）。窓の分の履歴を1つ積み、閉じたら取り除く。 */
function useBackCloses(onBack: () => void) {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    const mark = `allergy-sheet-${Math.random().toString(36).slice(2)}`;
    const href = window.location.href;
    let ours = true;
    window.history.pushState({ ...(window.history.state ?? {}), allergySheet: mark }, '', href);
    const onPop = (event: PopStateEvent) => {
      // 窓の分の履歴が外れた時だけ受ける。URL は変わらないので、ほかの戻るの仕組みには渡さない。
      if (!ours) return;
      if ((event.state as { allergySheet?: string } | null)?.allergySheet === mark) return;
      ours = false;
      event.stopImmediatePropagation();
      latest.current();
    };
    window.addEventListener('popstate', onPop, true);
    return () => {
      if (ours && (window.history.state as { allergySheet?: string } | null)?.allergySheet === mark) {
        // ボタン・外側で閉じた：積んだ履歴を取り除く。その戻る（URL が同じもの）だけを受けて止める。
        // 届かなかった時に、あとのお客さまの戻るを食べないよう、受け止めは少しの間だけにする。
        const stop = () => { window.clearTimeout(timer); window.removeEventListener('popstate', swallow, true); };
        const swallow = (event: PopStateEvent) => { if (window.location.href === href) event.stopImmediatePropagation(); stop(); };
        const timer = window.setTimeout(stop, 1000);
        window.addEventListener('popstate', swallow, true);
        window.history.back();
      }
      ours = false;
      window.removeEventListener('popstate', onPop, true);
    };
  }, []);
}

function AllergySheet({ options, initial, onClose, onDecide }: {
  options: readonly string[];
  initial: AllergyDraft;
  onClose: () => void;
  onDecide: (next: AllergyDraft) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | undefined>(undefined);
  const otherRef = useRef<HTMLInputElement | null>(null);
  const otherId = useId();
  useBackCloses(onClose);
  const decide = () => {
    // 何も選ばずに決定したら未回答のまま（「なし」にしない）。そのほかが空なら閉じずに知らせる。
    const checked = allergyPayload(draft, options);
    if (!checked.ok) {
      setError(checked.problem);
      if (draft.otherOn) otherRef.current?.focus();
      return;
    }
    onDecide(draft);
  };
  const change = (next: AllergyDraft) => { setDraft(next); setError(undefined); };
  return (
    <ConfirmDialog open surface="sheet" title="アレルギー" description={HINT} confirmLabel="決定" onConfirm={decide} onCancel={onClose} error={error}>
      <fieldset className="mt-3" aria-label="アレルギー" data-allergy-choices>
        <div className="flex flex-wrap gap-2">
          {allergyRows(options, draft).map(option => {
            const checked = draft.picked.includes(option);
            return (
              <FormChoiceRow key={option} selected={checked}>
                <ChoiceInput type="checkbox" checked={checked} onChange={() => change(toggleAllergyChoice(draft, option))} />
                <span className="whitespace-nowrap">{option === ALLERGY_NONE ? ALLERGY_NONE_LABEL : option}</span>
              </FormChoiceRow>
            );
          })}
          <FormChoiceRow selected={draft.otherOn}>
            <ChoiceInput type="checkbox" checked={draft.otherOn} aria-controls={draft.otherOn ? otherId : undefined} onChange={() => change(toggleAllergyChoice(draft, null))} />
            <span className="whitespace-nowrap">{ALLERGY_OTHER_LABEL}</span>
          </FormChoiceRow>
        </div>
        {draft.otherOn && (
          <div className="mt-2">
            <TextInput
              ref={otherRef}
              id={otherId}
              aria-label="そのほかのアレルギー"
              aria-invalid={error && !draft.otherText.trim() ? true : undefined}
              value={draft.otherText}
              onChange={event => change({ ...draft, otherText: event.target.value })}
              onFocus={event => { const input = event.currentTarget; window.setTimeout(() => input.scrollIntoView?.({ block: 'nearest' }), 300); }}
              placeholder="例：キウイ"
            />
            {/* 数え方は送る時の確かめと同じ（「…」は3文字・「ｶﾞ」は1文字）。打てる長さは縛らず、超えたら決める時に断る。 */}
            <FieldCount value={draft.otherText} length={allergyTextLength(draft.otherText)} max={ALLERGY_OTHER_MAX} />
          </div>
        )}
      </fieldset>
    </ConfirmDialog>
  );
}
