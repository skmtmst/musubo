import { useEffect, useId, useState } from 'react';
import DeferredSheet from './deferred-sheet.js';
import { FormPickerButton } from './forms/controls.js';
import { allergyDraftItems, type AllergyDraft } from '../lib/allergy-choice.js';

const loadAllergySheet = () => import('./allergy-sheet.js');

/** 押す前に、手が空いた時に窓を読んでおく。読めなくても、押した時に読み直せる。 */
function usePreloadAllergySheet() {
  useEffect(() => {
    const preload = () => { void loadAllergySheet().catch(() => undefined); };
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(preload, { timeout: 2000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(preload, 200);
    return () => window.clearTimeout(timer);
  }, []);
}

/**
 * アレルギーの欄（お客さまの画面）。フォームには押す欄だけを置き、押すと下の窓（allergy-sheet.tsx）で選ぶ。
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
  usePreloadAllergySheet();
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
      {/* 読み込み中・読めない時も、閉じる・読み直すができる。選んだ物は呼び出し元が持つので消えない。 */}
      {open ? (
        <DeferredSheet label="アレルギー" load={loadAllergySheet} onClose={() => setOpen(false)}>
          {AllergySheet => <AllergySheet options={options} initial={value} onClose={() => setOpen(false)} onDecide={next => { onChange(next); setOpen(false); }} />}
        </DeferredSheet>
      ) : null}
    </div>
  );
}
