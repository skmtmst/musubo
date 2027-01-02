import {
  isRestaurantFollowupVariable,
  parseFormAnswerInterpolation,
  parseInterpolationDefinitionReference,
  RESTAURANT_FOLLOWUP_VARIABLES,
} from '@line-crm/shared'
import type { InsertTokenNames } from './insert-tokens'

/**
 * 下見（LINEの見え方・お客さまの画面の見本）で、差し込みの記号を見本の値に置き換える。
 *
 * 送るときに置き換わる形（{{name}}・{{reservation.reservation_datetime}}・{{answer:…}} など）と、
 * 古い書き方（{名前}・{予約日時}・{awardedMiles}）のどちらも、記号のままスマホに出さない。
 * 値はここ1か所で持ち、画面ごとに別の見本を書かない。
 */
export const PREVIEW_SAMPLE = {
  name: '見本 花子',
  kana: 'みほん はなこ',
  birthday: '1995年4月1日',
  age: '30',
  email: 'sample@example.com',
  phone: '03-1234-5678',
  mobilePhone: '090-1234-5678',
  address: '東京都渋谷区1-2-3',
  allergy: 'なし',
  seatPreference: 'テーブル席',
  hours: '11:00〜20:00',
  date: '10月2日',
  time: '18:00',
  dateTime: '10月2日 18:00',
  account: 'お店の名前',
  url: 'https://example.com/sample',
  liffId: '1234567890-AbcdEfgh',
  courseName: 'おまかせコース',
  menuName: '季節のメニュー',
  staffName: '見本 太郎',
  guestCount: '2',
  reservation: '予約の内容',
  answer: '見本の回答',
  field: '見本の登録値',
  commonVar: '見本の共通情報',
  other: '見本の値',
  awardedMiles: '100',
  balance: '1,250',
} as const

export type PreviewSampleKind = 'name' | 'date' | 'other'

const DOUBLE = /\{\{\s*([^{}]+?)\s*\}\}/g
/** 古い書き方は日本語の名前とマイル通知の既知の名前だけを拾う（JSON などの波かっこは触らない）。 */
const SINGLE = /\{([぀-ヿ一-鿿々ー・]+|awardedMiles|balance)\}/g

const DATE_FORMAT_SAMPLES: Readonly<Record<string, string>> = {
  md_w: '10月2日(金)',
  ymd_w: '2026年10月2日(金)',
  md: '10月2日',
  ymd: '2026年10月2日',
  slash_md_w: '10/2(金)',
  slash_ymd_w: '2026/10/2(金)',
  slash_md: '10/2',
  slash_ymd: '2026/10/2',
}

function lookupTokenName(
  source: ReadonlyMap<string, string> | Record<string, string> | undefined,
  key: string,
): string | null {
  if (!source) return null
  const value = source instanceof Map
    ? source.get(key)
    : Object.hasOwn(source, key)
      ? (source as Record<string, string>)[key]
      : undefined
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function sampleForFixedFieldKey(fieldKey: string): { value: string; kind: PreviewSampleKind } | null {
  if (fieldKey === 'fixed_name') return { value: PREVIEW_SAMPLE.name, kind: 'name' }
  if (fieldKey === 'fixed_kana') return { value: PREVIEW_SAMPLE.kana, kind: 'other' }
  if (fieldKey === 'fixed_birthday') return { value: PREVIEW_SAMPLE.birthday, kind: 'date' }
  if (fieldKey === 'fixed_age') return { value: PREVIEW_SAMPLE.age, kind: 'other' }
  if (fieldKey === 'fixed_email') return { value: PREVIEW_SAMPLE.email, kind: 'other' }
  if (fieldKey === 'fixed_tel') return { value: PREVIEW_SAMPLE.mobilePhone, kind: 'other' }
  if (fieldKey === 'fixed_address') return { value: PREVIEW_SAMPLE.address, kind: 'other' }
  if (fieldKey === 'fixed_allergy') return { value: PREVIEW_SAMPLE.allergy, kind: 'other' }
  if (fieldKey === 'fixed_anniversary') return { value: PREVIEW_SAMPLE.date, kind: 'date' }
  if (fieldKey === 'fixed_seat_preference') return { value: PREVIEW_SAMPLE.seatPreference, kind: 'other' }
  return null
}

function sampleForReservationKey(resKey: string): { value: string; kind: PreviewSampleKind } {
  if (resKey === 'reservation_datetime') return { value: PREVIEW_SAMPLE.dateTime, kind: 'date' }
  if (resKey === 'date') return { value: PREVIEW_SAMPLE.date, kind: 'date' }
  if (resKey === 'time') return { value: PREVIEW_SAMPLE.time, kind: 'date' }
  if (resKey === 'course_name') return { value: PREVIEW_SAMPLE.courseName, kind: 'other' }
  if (resKey === 'menu_name') return { value: PREVIEW_SAMPLE.menuName, kind: 'other' }
  if (resKey === 'staff_name') return { value: PREVIEW_SAMPLE.staffName, kind: 'other' }
  if (resKey === 'guest_count') return { value: PREVIEW_SAMPLE.guestCount, kind: 'other' }
  if (resKey === 'meet_url' || resKey.endsWith('_url')) return { value: PREVIEW_SAMPLE.url, kind: 'other' }
  if (resKey === 'store_name') return { value: PREVIEW_SAMPLE.account, kind: 'other' }
  return { value: PREVIEW_SAMPLE.reservation, kind: 'other' }
}

function sampleForPrimaryVarKey(varKey: string): { value: string; kind: PreviewSampleKind } | null {
  if (isRestaurantFollowupVariable(varKey)) return { value: RESTAURANT_FOLLOWUP_VARIABLES[varKey].sample, kind: varKey.startsWith('restaurant_visit_') || varKey === 'restaurant_hold_until' ? 'date' : 'other' }
  if (varKey === 'reservation_datetime' || varKey === 'closure_datetime') return { value: PREVIEW_SAMPLE.dateTime, kind: 'date' }
  if (varKey === 'next_visit_date') return { value: PREVIEW_SAMPLE.date, kind: 'date' }
  if (varKey === 'guest_count') return { value: PREVIEW_SAMPLE.guestCount, kind: 'other' }
  if (varKey === 'course_name') return { value: PREVIEW_SAMPLE.courseName, kind: 'other' }
  if (varKey === 'store_phone') return { value: PREVIEW_SAMPLE.phone, kind: 'other' }
  if (varKey === 'shop_hours' || varKey === 'hours') return { value: PREVIEW_SAMPLE.hours, kind: 'other' }
  if (varKey === 'store_name') return { value: PREVIEW_SAMPLE.account, kind: 'other' }
  if (varKey === 'meet_url' || varKey.endsWith('_url')) return { value: PREVIEW_SAMPLE.url, kind: 'other' }
  return null
}

function sampleForFallbackVarKey(varKey: string): { value: string; kind: PreviewSampleKind } | null {
  if (varKey === 'business_hours') return { value: PREVIEW_SAMPLE.hours, kind: 'other' }
  if (varKey === 'menu_name') return { value: PREVIEW_SAMPLE.menuName, kind: 'other' }
  if (varKey === 'staff_name') return { value: PREVIEW_SAMPLE.staffName, kind: 'other' }
  if (varKey === 'new_item') return { value: PREVIEW_SAMPLE.menuName, kind: 'other' }
  if (varKey === 'aftercare') return { value: '保湿ケアのご案内', kind: 'other' }
  if (varKey === 'meeting_location') return { value: 'オンライン会場', kind: 'other' }
  if (varKey === 'bring_items') return { value: '筆記用具', kind: 'other' }
  if (varKey === 'consultation_result') return { value: '面談のまとめ', kind: 'other' }
  return null
}

function sampleFor(key: string, tokenNames?: InsertTokenNames): { value: string; kind: PreviewSampleKind } {
  const k = key.trim()
  if (k === 'awardedMiles') return { value: PREVIEW_SAMPLE.awardedMiles, kind: 'other' }
  if (k === 'balance') return { value: PREVIEW_SAMPLE.balance, kind: 'other' }
  if (k === 'name' || k === 'friend.name' || k === '名前' || k === 'お名前' || k === '友だちの名前') {
    return { value: PREVIEW_SAMPLE.name, kind: 'name' }
  }
  if (k === 'liff_id') return { value: PREVIEW_SAMPLE.liffId, kind: 'other' }
  if (k === 'account.name' || k === 'store_name' || k === '店名' || k === 'アカウント名') {
    return { value: PREVIEW_SAMPLE.account, kind: 'other' }
  }
  if (k === '店の電話番号' || k === '電話番号') return { value: PREVIEW_SAMPLE.phone, kind: 'other' }
  if (k === '予約ページ') return { value: PREVIEW_SAMPLE.url, kind: 'other' }
  if (k === 'reservation_datetime' || k === '予約日時' || k === '日時') {
    return { value: PREVIEW_SAMPLE.dateTime, kind: 'date' }
  }
  const dateMatch = /^date(?:[+-]\d+)?(?::([a-z_]+))?$/.exec(k)
  if (dateMatch) {
    const formatted = dateMatch[1] ? DATE_FORMAT_SAMPLES[dateMatch[1]] : undefined
    return { value: formatted ?? PREVIEW_SAMPLE.date, kind: 'date' }
  }
  if (k.startsWith('date:') || k.startsWith('date+') || k.startsWith('date-') || k === '日付' || k === '予約日' || k === '来店日') {
    return { value: PREVIEW_SAMPLE.date, kind: 'date' }
  }
  if (k === '時刻' || k === '予約時刻' || k === 'time') return { value: PREVIEW_SAMPLE.time, kind: 'date' }
  if (k.startsWith('days_until:')) return { value: 'あと3日', kind: 'date' }

  if (k.startsWith('reservation.')) {
    return sampleForReservationKey(k.slice('reservation.'.length))
  }
  if (k === 'course_name' || k === 'menu_name' || k === 'staff_name' || k === 'guest_count') {
    return sampleForReservationKey(k)
  }

  if (parseFormAnswerInterpolation(k) !== null || k.startsWith('answer:')) {
    const named = lookupTokenName(tokenNames?.answers, k)
    return { value: named ?? PREVIEW_SAMPLE.answer, kind: 'other' }
  }

  const ref = parseInterpolationDefinitionReference(k)
  if (ref) {
    if (ref.kind === 'friend_field') {
      const fixed = sampleForFixedFieldKey(ref.key)
      if (fixed) return fixed
      const named = lookupTokenName(tokenNames?.fields, ref.key) ?? lookupTokenName(tokenNames?.fields, ref.definitionId)
      return { value: named ?? PREVIEW_SAMPLE.field, kind: 'other' }
    }
    const primaryVar = sampleForPrimaryVarKey(ref.key)
    if (primaryVar) return primaryVar
    const namedVar = lookupTokenName(tokenNames?.vars, ref.key) ?? lookupTokenName(tokenNames?.vars, ref.definitionId)
    if (namedVar) return { value: namedVar, kind: 'other' }
    const fallbackVar = sampleForFallbackVarKey(ref.key)
    if (fallbackVar) return fallbackVar
    return { value: PREVIEW_SAMPLE.commonVar, kind: 'other' }
  }
  if (k.startsWith('field_ref:')) {
    const lastKey = k.split(':').at(-1) ?? ''
    return sampleForFixedFieldKey(lastKey) ?? { value: lookupTokenName(tokenNames?.fields, lastKey) ?? PREVIEW_SAMPLE.field, kind: 'other' }
  }
  if (k.startsWith('var_ref:')) {
    const lastKey = k.split(':').at(-1) ?? ''
    return (
      sampleForPrimaryVarKey(lastKey)
      ?? (lookupTokenName(tokenNames?.vars, lastKey) ? { value: lookupTokenName(tokenNames?.vars, lastKey)!, kind: 'other' } : null)
      ?? sampleForFallbackVarKey(lastKey)
      ?? { value: PREVIEW_SAMPLE.commonVar, kind: 'other' }
    )
  }

  if (k === 'meet_url' || k.endsWith('_url') || k === 'URL') return { value: PREVIEW_SAMPLE.url, kind: 'other' }

  if (k.startsWith('var.')) {
    const varKey = k.slice(4)
    const primary = sampleForPrimaryVarKey(varKey)
    if (primary) return primary
    const named = lookupTokenName(tokenNames?.vars, varKey)
    if (named) return { value: named, kind: 'other' }
    const fallback = sampleForFallbackVarKey(varKey)
    if (fallback) return fallback
  }
  if (k.startsWith('field.')) {
    const fieldKey = k.slice(6)
    const fixed = sampleForFixedFieldKey(fieldKey)
    if (fixed) return fixed
    const named = lookupTokenName(tokenNames?.fields, fieldKey)
    return { value: named ?? PREVIEW_SAMPLE.field, kind: 'other' }
  }
  return { value: '［差し込みの値］', kind: 'other' }
}

/** 差し込みを見本の値にした文と、置き換えた種類。置き換えが無ければ `kinds` は空。 */
export function fillPreviewSample(text: string, tokenNames?: InsertTokenNames): { text: string; kinds: PreviewSampleKind[] } {
  const kinds = new Set<PreviewSampleKind>()
  const swap = (_: string, key: string) => {
    const sample = sampleFor(key, tokenNames)
    kinds.add(sample.kind)
    return sample.value
  }
  const filled = text.replace(DOUBLE, swap).replace(SINGLE, swap)
  return { text: filled, kinds: [...kinds] }
}

/** 下見の下に小さく添える言葉。置き換えが無ければ null。 */
export function previewSampleNote(kinds: readonly PreviewSampleKind[]): string | null {
  if (kinds.length === 0) return null
  if (kinds.includes('name')) return kinds.includes('date') ? '名前と日時は見本です' : '名前は見本です'
  if (kinds.includes('date')) return '日時は見本です'
  return '差し込んだ値は見本です'
}
