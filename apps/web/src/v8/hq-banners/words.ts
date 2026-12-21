/*
 * ★V8 バナー生成の言葉と小さな計算（画面から写した。src/app は import しない）。
 */
import { describeApiFailure, isApiErrorInstance, japaneseDetailOf } from '@/components/shared/api-error-message'
import { parseJstDateTime, type BannerImage, type BannerPreset } from '@/lib/hq-banners'
import { formatDate as polishFormatDate } from '@/lib/format'


/** 権限が無いときの案内（管理画面 と同じ文）。 */
export const BANNER_FORBIDDEN = 'この操作はオーナーか管理者だけができます。必要なときはオーナーか管理者の方に操作してもらってください。'

/** M022：原文のまま出さず、共通の状態別案内へ渡す（管理画面 と同じ）。 */
export function bannerFailureMessage(caught: unknown, action: string): string {
  return japaneseDetailOf(caught) || describeApiFailure(caught, action, { forbidden: BANNER_FORBIDDEN })
}

/** 生成で AI を使うアカウントが要求に無いときの案内。上のバーの店ではなく、右の欄の選ぶ場所を指す。 */
export const BANNER_AI_ACCOUNT_REQUIRED = 'AIを使うアカウントを選んでください（右の欄のいちばん上「AI を使うアカウント」で選べます）'

/** ［生成する］を押したのに AI を使うアカウントが未選択のとき、欄の下に出す1行。 */
export const AI_ACCOUNT_FIELD_ERROR = 'AIを使うアカウントを選んでください'

/** Worker が account_id_required（ACCOUNT_ID_REQUIRED も）で断ったか。 */
export function isAiAccountRequired(caught: unknown): boolean {
  if (isApiErrorInstance(caught)) return caught.code?.toLowerCase() === 'account_id_required'
  // 旧形式の Error もコードとの一致だけを調べ、本文は画面へ返さない。
  const matches = caught instanceof Error && /^account_id_required$/i.test(caught.message)
  return matches
}

/** 生成の開始の失敗文。AI を使うアカウントが無い断りだけバナー生成の言葉にし、ほかは共通の対応表のまま。 */
export function generationStartFailureMessage(caught: unknown): string {
  return isAiAccountRequired(caught) ? BANNER_AI_ACCOUNT_REQUIRED : describeApiFailure(caught, '生成の開始', { scope: 'hq' })
}

/** 「9/30」。カードの「更新」に使う（「8 枚 ・ 9/30 更新」）。 */
export function monthDay(iso: string): string {
  return polishFormatDate(iso, { style: 'list-day', fallback: '—' })
}

/** 「9/30 10:12」。画像の詳細の「作成」に使う。 */
export function monthDayTime(iso: string): string {
  return polishFormatDate(iso, { style: 'detail' })
}

/**
 * 画像の用途の短い名前（絵の「リッチメッセージ」「リッチメニュー」「Instagram 4:5」「ストーリー 9:16」「カード 3:2」）。
 * 用途が分からない画像は縦横比だけ。
 */
export function shortPresetLabel(preset: BannerPreset | null | undefined, image?: Pick<BannerImage, 'generation'>): string {
  const ratio = image?.generation?.aspectRatio ?? preset?.aspectRatio ?? ''
  if (typeof ratio !== 'string' || (preset && typeof preset.key !== 'string')) return '用途を確認できません'
  if (!preset) return ratio || '—'
  if (preset.key.startsWith('line_rich_menu')) return 'リッチメニュー'
  if (preset.key === 'line_rich_message') return 'リッチメッセージ'
  if (preset.key === 'line_card') return `カード ${ratio}`
  if (preset.key.startsWith('sns_instagram')) return `Instagram ${ratio}`
  if (preset.key === 'sns_story') return `ストーリー ${ratio}`
  return typeof preset.label === 'string' ? preset.label : '用途を確認できません'
}

/** プロジェクトの中の画像の札（「リッチメッセージ・1:1」「カード・3:2」）。 */
export function tileLabel(preset: BannerPreset | null | undefined, image: Pick<BannerImage, 'generation' | 'source'>): string {
  if (image.source === 'upload') return '取り込み'
  const ratio = image.generation?.aspectRatio ?? preset?.aspectRatio ?? ''
  if (typeof ratio !== 'string' || (preset && typeof preset.key !== 'string')) return '用途を確認できません'
  const name = !preset ? '' : preset.key === 'line_card' ? 'カード' : preset.key.startsWith('line_rich_menu') ? 'リッチメニュー' : preset.key === 'line_rich_message' ? 'リッチメッセージ' : typeof preset.label === 'string' ? preset.label : '用途を確認できません'
  return [name, ratio].filter(Boolean).join('・') || '—'
}
