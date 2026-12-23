import { describe, expect, it } from 'vitest'
import { couponDraftPayload, couponDraftProblems, couponDraftSaveProblems, initialCouponDraft, type CouponDraft } from './coupon-draft'
import { defaultCouponInstructions } from '@line-crm/shared'

describe('クーポン編集の保存値', () => {
  it('新規は割引・円引きで始まり、金額が入るまで公開できない。無料・プレゼント・その他は金額が要らない', () => {
    const draft = initialCouponDraft()
    expect(draft).toMatchObject({ couponType: 'discount', mode: 'amount', cashbackMode: 'amount' })
    expect(couponDraftProblems(draft).benefit).toBeTruthy()
    expect(couponDraftPayload({ ...draft, amount: '500' })).toMatchObject({ couponType: 'discount', discount: { mode: 'amount', amountYen: 500 } })
    expect(couponDraftPayload({ ...draft, amount: '500' })).not.toHaveProperty('cashback')
    for (const couponType of ['free', 'present', 'other'] as const) {
      expect(couponDraftProblems({ ...draft, couponType }).benefit).toBeNull()
      expect(couponDraftPayload({ ...draft, couponType, amount: '500' })).toMatchObject({ couponType, discount: { mode: 'none' } })
    }
  })
  it.each([
    [{ cashbackMode: 'amount' as const, cashbackAmount: '1000' }, { mode: 'amount', amountYen: 1000 }, false],
    [{ cashbackMode: 'percent' as const, cashbackPercent: '100' }, { mode: 'percent', percent: 100 }, false],
    [{ cashbackMode: 'none' as const, cashbackAmount: '1000' }, { mode: 'none' }, false],
    [{ cashbackMode: 'amount' as const, cashbackAmount: '0' }, { mode: 'amount', amountYen: 0 }, true],
    [{ cashbackMode: 'percent' as const, cashbackPercent: '101' }, { mode: 'percent', percent: 101 }, true],
    [{ cashbackMode: 'amount' as const }, { mode: 'amount', amountYen: NaN }, true],
  ])('キャッシュバックは選んでいる行だけを保存し、範囲は保存と同じ基準: %j', (patch, cashback, invalid) => {
    const draft = { ...initialCouponDraft(), couponType: 'cashback' as const, amount: '500', ...patch }
    expect(couponDraftPayload(draft)).toMatchObject({ couponType: 'cashback', discount: { mode: 'none' }, cashback })
    expect(Boolean(couponDraftProblems(draft).benefit)).toBe(invalid)
  })
  it('以前の「種類の表示なし」は札なしのまま開き、保存できる', () => {
    const old = { couponType: 'none', discount: { mode: 'none' }, instructions: '案内' }
    const draft = initialCouponDraft(old)
    expect(draft.couponType).toBe('none')
    expect(couponDraftProblems({ ...draft, conditions: '平日のみ' }, old).benefit).toBeNull()
    expect(couponDraftPayload({ ...draft, conditions: '平日のみ' }, old)).toMatchObject({ couponType: 'none', discount: { mode: 'none' } })
  })
  it('旧データを開いただけでは種類・割引・ガイドを補完しない', () => {
    const old = { description: 'あ'.repeat(600), title: 'あ'.repeat(61), maxUsesPerFriend: 3, useActions: [{ type: 'tag_add', tagId: 'tag-1' }], imageMediaId: 'media-1' }
    const original = JSON.stringify(old), draft = initialCouponDraft(old)
    expect(draft.instructions).toBe(old.description)
    expect(couponDraftPayload(draft, old)).toEqual({})
    expect(couponDraftProblems(draft, old)).toEqual({ benefit: null, conditions: null, code: null, instructions: null })
    expect(JSON.stringify(old)).toBe(original)
  })
  it('新規のガイドは3行、金額は未入力のまま公開できない', () => {
    const draft = { ...initialCouponDraft(), couponType: 'discount' as const }
    expect(draft.instructions).toBe(defaultCouponInstructions())
    expect(draft.instructions.split('\n')).toHaveLength(3)
    expect(couponDraftProblems(draft).benefit).toBeTruthy()
    expect(couponDraftProblems({ ...draft, amount: '500' }).benefit).toBeNull()
  })
  it.each([
    [{ mode: 'percent' as const, percent: '0' }, 'benefit'],
    [{ mode: 'price' as const, before: '100', after: '100' }, 'benefit'],
    [{ conditions: 'あ'.repeat(31) }, 'conditions'],
    [{ showCode: true, code: '\n' }, 'code'],
    [{ instructions: 'あ'.repeat(501) }, 'instructions'],
  ])('不正値は画面でも保存と同じ基準で拒む: %j', (patch, field) => {
    expect(couponDraftProblems({ ...initialCouponDraft(), couponType: 'discount', amount: '500', ...patch })[field as keyof ReturnType<typeof couponDraftProblems>]).toBeTruthy()
  })
  it('コード非表示はnullを送り、既存の任意情報は変更しない', () => {
    const old = { couponType: 'discount', discount: { mode: 'amount', amountYen: 500 }, instructions: '案内', code: { text: 'SALE' }, legacyNote: '保持' }
    const draft = { ...initialCouponDraft(old), showCode: false }
    expect({ ...old, ...couponDraftPayload(draft, old) }).toMatchObject({ legacyNote: '保持', discount: { mode: 'amount', amountYen: 500 }, code: null, instructions: '案内' })
  })
})

describe('下書きの保存では、空の欄は許し、入っている値は1つずつ確かめる', () => {
  const draft = (patch: Partial<CouponDraft>): CouponDraft => ({ ...initialCouponDraft(undefined), ...patch })
  it.each([
    ['割引前だけ0', { mode: 'price' as const, before: '0', after: '' }],
    ['割引前だけ負', { mode: 'price' as const, before: '-100', after: '' }],
    ['割引前だけ範囲外', { mode: 'price' as const, before: '10000000', after: '' }],
    ['割引後だけ負', { mode: 'price' as const, before: '', after: '-1' }],
    ['割引後だけ範囲外', { mode: 'price' as const, before: '', after: '10000000' }],
    ['割引前が割引後以下', { mode: 'price' as const, before: '500', after: '800' }],
    ['円引き0', { mode: 'amount' as const, amount: '0' }],
    ['円引き負', { mode: 'amount' as const, amount: '-5' }],
    ['割引率100', { mode: 'percent' as const, percent: '100' }],
    ['割引率0', { mode: 'percent' as const, percent: '0' }],
  ])('%s は下書きでも止める', (_, patch) => {
    expect(couponDraftSaveProblems(draft(patch)).benefit).toBeTruthy()
  })
  it.each([
    ['キャッシュバック0円', { cashbackMode: 'amount' as const, cashbackAmount: '0' }],
    ['キャッシュバック率101', { cashbackMode: 'percent' as const, cashbackPercent: '101' }],
  ])('%s は下書きでも止める', (_, patch) => {
    expect(couponDraftSaveProblems(draft({ couponType: 'cashback', ...patch })).benefit).toBeTruthy()
  })
  it.each([
    ['割引前と割引後が空', { mode: 'price' as const, before: '', after: '' }],
    ['割引前だけ正しい', { mode: 'price' as const, before: '1000', after: '' }],
    ['割引後だけ0', { mode: 'price' as const, before: '', after: '0' }],
    ['円引きが空', { mode: 'amount' as const, amount: '' }],
    ['割引率が空', { mode: 'percent' as const, percent: '' }],
  ])('%s は下書きなら止めない', (_, patch) => {
    expect(couponDraftSaveProblems(draft(patch)).benefit).toBeNull()
  })
  it('空の利用ガイドと、表示するのに空のコードは下書きなら止めない', () => {
    const problems = couponDraftSaveProblems(draft({ instructions: '', showCode: true, code: '' }))
    expect(problems.instructions).toBeNull()
    expect(problems.code).toBeNull()
  })
})
