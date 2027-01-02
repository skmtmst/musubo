import type { FormTheme } from './types/form-layout.js';

// お客さまの画面が最初に読む色の決まり。入力欄・検証（form-layout）はフォームの画面だけが後から読むので、ここから読み込まない。

export const FORM_THEME_DEFAULT: FormTheme = {
  main: "#008f3d",
  sub: "#e8f8ee",
  accent: "#175cd3",
  error: "#e5484d",
  text: "#1d1d1f",
  fontFamily: "sans",
  cornerRadius: "medium",
  backgroundImageUrl: null,
};

/** 保存前にテーマの値を許可した形へ絞る。 */
export function normalizeFormTheme(input: unknown): FormTheme {
  const raw = input && typeof input === "object"
    ? (input as Record<string, unknown>)
    : {};
  const hex = (value: unknown, fallback: string) =>
    typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
  const backgroundImageUrl = typeof raw.backgroundImageUrl === "string"
    && /^https:\/\//i.test(raw.backgroundImageUrl)
    ? raw.backgroundImageUrl.slice(0, 2048)
    : null;

  return {
    main: hex(raw.main, FORM_THEME_DEFAULT.main),
    sub: hex(raw.sub, FORM_THEME_DEFAULT.sub),
    accent: hex(raw.accent, FORM_THEME_DEFAULT.accent),
    error: hex(raw.error, FORM_THEME_DEFAULT.error),
    text: hex(raw.text, FORM_THEME_DEFAULT.text),
    fontFamily: raw.fontFamily === "serif" ? "serif" : "sans",
    cornerRadius: raw.cornerRadius === "none" || raw.cornerRadius === "round"
      ? raw.cornerRadius
      : "medium",
    backgroundImageUrl,
  };
}

/** 文字と背景の組み合わせに求めるコントラスト比（WCAG AA と同じ 4.5:1）。 */
export const FORM_THEME_MIN_CONTRAST = 4.5;

/**
 * テーマの文字色と背景色の組み合わせが読めるか。
 *
 * P（回答フォームの読みにくい色）：お客さま画面は文字（text）を背景（sub）
 * の上に置く（`apps/liff/src/pages/Form.tsx`・`form-preview.tsx`）。この2色の
 * 差が 4.5:1 未満なら注意を返す。保存・公開は妨げない。問題なければ null。
 */
export function formThemeContrastError(theme: FormTheme): string | null {
  const ratio = contrastRatio(theme.text, theme.sub);
  if (ratio >= FORM_THEME_MIN_CONTRAST) return null;
  const shown = Math.floor(ratio * 10) / 10;
  return `文字と背景の色が近く、読みづらい可能性があります（いま ${shown}:1、4.5:1以上を推奨します）。文字か背景の色を変えると読みやすくなります`;
}

/** 主ボタンの背景に対して、4.5:1以上を優先して読みやすい文字色を返す。 */
export function formThemeButtonText(theme: FormTheme): string {
  const white = contrastRatio(theme.main, "#ffffff");
  const body = contrastRatio(theme.main, theme.text);
  if (white >= 4.5 && white >= body) return "#ffffff";
  if (body >= 4.5) return theme.text;
  return contrastRatio(theme.main, "#000000") >= white ? "#000000" : "#ffffff";
}

function contrastRatio(left: string, right: string): number {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255);
    const [r, g, b] = channels.map((channel) =>
      channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = luminance(left);
  const b = luminance(right);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
