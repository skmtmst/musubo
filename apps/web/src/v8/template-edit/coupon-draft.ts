import { couponPresentationError, defaultCouponInstructions, hasCouponPresentation, isCouponType, type CouponType } from '@line-crm/shared'

export type CouponDraft = {
  /** 'none' は以前の「種類の表示なし」。新しく作るときは 5 種類から選ぶ（初めは割引）。 */
  couponType: CouponType | 'none'
  mode: 'amount' | 'percent' | 'price' | 'none'
  amount: string; percent: string; before: string; after: string
  /** キャッシュバックの表示。行を切り替えても、打った数字は消さない（保存するのは選んでいる行だけ）。 */
  cashbackMode: 'amount' | 'percent' | 'none'
  cashbackAmount: string; cashbackPercent: string
  conditions: string; showCode: boolean; code: string; instructions: string
}
const text = (value: unknown) => typeof value === 'string' ? value : ''
const number = (value: unknown) => typeof value === 'number' ? String(value) : ''
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

export function initialCouponDraft(payload?: Record<string, unknown>, visual = false): CouponDraft {
  const discount = object(payload?.discount), cashback = object(payload?.cashback), code = object(payload?.code)
  return {
    couponType: payload ? isCouponType(payload.couponType) ? payload.couponType : 'none' : 'discount',
    mode: payload ? ['amount', 'percent', 'price'].includes(String(discount.mode)) ? discount.mode as CouponDraft['mode'] : 'none' : visual ? 'percent' : 'amount',
    amount: number(discount.amountYen), percent: payload ? number(discount.percent) : visual ? '20' : '',
    before: number(discount.beforeYen), after: number(discount.afterYen),
    cashbackMode: payload ? ['amount', 'percent'].includes(String(cashback.mode)) ? cashback.mode as CouponDraft['cashbackMode'] : 'none' : 'amount',
    cashbackAmount: number(cashback.amountYen), cashbackPercent: number(cashback.percent),
    conditions: text(payload?.conditions), showCode: Boolean(text(code.text)), code: text(code.text),
    instructions: payload ? text(payload.instructions) || text(payload.description) : defaultCouponInstructions(),
  }
}

const numeric = (value: string) => value.trim() ? Number(value) : NaN

/** Untouched legacy records do not acquire new fields or a replacement guide. */
export function couponDraftPayload(draft: CouponDraft, original?: Record<string, unknown>): Record<string, unknown> {
  if (original && JSON.stringify(draft) === JSON.stringify(initialCouponDraft(original))) {
    return Object.fromEntries(['couponType', 'discount', 'cashback', 'conditions', 'code', 'instructions'].filter(key => key in original).map(key => [key, original[key]]))
  }
  const discount = draft.couponType !== 'discount' || draft.mode === 'none' ? { mode: 'none' }
    : draft.mode === 'amount' ? { mode: 'amount', amountYen: numeric(draft.amount) }
    : draft.mode === 'percent' ? { mode: 'percent', percent: numeric(draft.percent) }
    : { mode: 'price', beforeYen: numeric(draft.before), afterYen: numeric(draft.after) }
  const cashback = draft.couponType !== 'cashback' ? null
    : draft.cashbackMode === 'amount' ? { mode: 'amount', amountYen: numeric(draft.cashbackAmount) }
    : draft.cashbackMode === 'percent' ? { mode: 'percent', percent: numeric(draft.cashbackPercent) } : { mode: 'none' }
  return { couponType: draft.couponType, discount, ...(cashback ? { cashback } : {}), conditions: draft.conditions.trim(), code: draft.showCode ? { text: draft.code.trim() } : null, instructions: draft.instructions.trim() }
}

export function couponDraftProblems(draft: CouponDraft, original?: Record<string, unknown>) {
  const payload = couponDraftPayload(draft, original)
  // The existing validator owns numeric ranges and field lengths; the editor only assigns errors to fields.
  return {
    benefit: couponPresentationError({ couponType: payload.couponType, discount: payload.discount, cashback: payload.cashback }),
    conditions: couponPresentationError({ conditions: payload.conditions }),
    code: couponPresentationError({ code: payload.code }),
    instructions: !draft.instructions.trim() ? '利用ガイドを入力してください'
      : couponPresentationError({ couponType: hasCouponPresentation(payload) ? 'none' : undefined, instructions: payload.instructions }),
  }
}

/**
 * まだ打っていない欄。下書きの保存では足りないままでよく、公開のときだけ「入力してください」にする。
 * 打った値の形（範囲・文字数）は下書きでも確かめる。
 */
export function couponDraftBlanks(draft: CouponDraft) {
  const blank = (value: string) => !value.trim()
  const benefit = draft.couponType === 'discount'
    ? draft.mode === 'amount' ? blank(draft.amount)
      : draft.mode === 'percent' ? blank(draft.percent)
      : draft.mode === 'price' ? blank(draft.before) && blank(draft.after) : false
    : draft.couponType === 'cashback'
      ? draft.cashbackMode === 'amount' ? blank(draft.cashbackAmount) : draft.cashbackMode === 'percent' ? blank(draft.cashbackPercent) : false
      : false
  return { benefit, code: draft.showCode && blank(draft.code), instructions: blank(draft.instructions) }
}

/** 下書きの保存で止める物。空の欄は許し、入っている値は公開と同じ決まりで1つずつ確かめる。 */
export function couponDraftSaveProblems(draft: CouponDraft, original?: Record<string, unknown>) {
  const filled = (value: string) => Boolean(value.trim())
  // 割引前・割引後の片方だけが入っている時は、空の側を入っている値と食い違わない数で埋めて確かめる。
  const checked = draft.mode === 'price' && filled(draft.before) !== filled(draft.after)
    ? filled(draft.before) ? { ...draft, after: '0' } : { ...draft, before: String(Number(draft.after) + 1) }
    : draft
  const problems = couponDraftProblems(checked, original)
  const blanks = couponDraftBlanks(draft)
  return {
    benefit: blanks.benefit ? null : problems.benefit,
    conditions: problems.conditions,
    code: blanks.code ? null : problems.code,
    instructions: blanks.instructions ? null : problems.instructions,
  }
}
