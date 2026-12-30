import spec from './inquiry-form.json';

/**
 * 公式サイトのお問い合わせフォームの選択肢。
 * サイト（sites/musubo）は TypeScript を読めないので、言葉は inquiry-form.json だけに書き、両方がそこから読む。
 */
export const INQUIRY_TOPICS: readonly string[] = spec.topics;
export const INQUIRY_SOURCES: readonly string[] = spec.sources;
