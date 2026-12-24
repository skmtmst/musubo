import { describe, expect, it } from 'vitest';
import { allergyDraftItems, allergyDraftText, allergyPayload, allergyRejected, allergyRows, EMPTY_ALLERGY_DRAFT, toggleAllergyChoice, type AllergyDraft } from './allergy-choice';

const OPTIONS = ['卵', '乳', '小麦', 'えび'];
const draft = (patch: Partial<AllergyDraft>): AllergyDraft => ({ ...EMPTY_ALLERGY_DRAFT, ...patch });

describe('お客さまのアレルギーの選び方', () => {
  it('「なし」とほかは同時に選べない', () => {
    const picked = toggleAllergyChoice(toggleAllergyChoice(EMPTY_ALLERGY_DRAFT, '卵'), null);
    expect(picked).toEqual({ picked: ['卵'], otherOn: true, otherText: '' });
    expect(toggleAllergyChoice({ ...picked, otherText: 'キウイ' }, 'なし')).toEqual({ picked: ['なし'], otherOn: false, otherText: 'キウイ' });
    expect(toggleAllergyChoice(draft({ picked: ['なし'] }), '乳')).toEqual(draft({ picked: ['乳'] }));
  });
  it('もう一度押すと外れ、全部外すと未回答に戻る', () => {
    expect(toggleAllergyChoice(draft({ picked: ['卵'] }), '卵')).toEqual(EMPTY_ALLERGY_DRAFT);
    expect(toggleAllergyChoice(draft({ otherOn: true, otherText: 'キウイ' }), null)).toEqual(draft({ otherText: 'キウイ' }));
  });
  it('欄に出す中身はお店の画面と同じ書き方で、品目ごとに分かれる', () => {
    const value = draft({ picked: ['卵', 'えび'], otherOn: true, otherText: ' キウイ ' });
    expect(allergyDraftItems(value)).toEqual(['卵', 'えび', 'その他：キウイ']);
    expect(allergyDraftText(value)).toBe('卵、えび、その他：キウイ');
    expect(allergyDraftText(draft({ otherOn: true }))).toBe('');
  });
  it('お店の候補から外れた選択済みの物も消さずに並べる', () => {
    expect(allergyRows(OPTIONS, draft({ picked: ['そば'] }))).toEqual(['なし', ...OPTIONS, 'そば']);
    expect(allergyRows(['なし', '卵'], EMPTY_ALLERGY_DRAFT)).toEqual(['なし', '卵']);
  });
});

describe('送る形', () => {
  it('候補は option、候補に無い物とそのほかは other で送る', () => {
    expect(allergyPayload(draft({ picked: ['卵', 'そば'], otherOn: true, otherText: 'キウイ' }), OPTIONS)).toEqual({ ok: true, allergies: [{ kind: 'option', value: '卵' }, { kind: 'other', value: 'そば' }, { kind: 'other', value: 'キウイ' }] });
  });
  it('候補を確かめられない時は「なし」以外をすべて other で送る', () => {
    expect(allergyPayload(draft({ picked: ['卵'] }), OPTIONS, true)).toEqual({ ok: true, allergies: [{ kind: 'other', value: '卵' }] });
    expect(allergyPayload(draft({ picked: ['なし'] }), OPTIONS, true)).toEqual({ ok: true, allergies: [{ kind: 'option', value: 'なし' }] });
  });
  it('未回答は空のまま（「なし」に変えない）', () => {
    expect(allergyPayload(EMPTY_ALLERGY_DRAFT, OPTIONS)).toEqual({ ok: true, allergies: [] });
  });
  it('そのほかが空・長すぎ・「なし」の意味の時は送らずに知らせる', () => {
    expect(allergyPayload(draft({ otherOn: true, otherText: '  ' }), OPTIONS)).toEqual({ ok: false, problem: 'そのほかのアレルギーを書いてください' });
    expect(allergyPayload(draft({ otherOn: true, otherText: 'あ'.repeat(101) }), OPTIONS)).toEqual({ ok: false, problem: 'そのほかのアレルギーは100文字以内で書いてください' });
    expect(allergyPayload(draft({ otherOn: true, otherText: 'あ'.repeat(100) }), OPTIONS).ok).toBe(true);
    expect(allergyPayload(draft({ otherOn: true, otherText: 'なし' }), OPTIONS)).toEqual({ ok: false, problem: 'アレルギーがない場合は「なし」を選んでください' });
  });
  it('そのほかに書いた表記ゆれは既存の正規化だけで候補にし、同じ食材は1つにする', () => {
    expect(allergyPayload(draft({ otherOn: true, otherText: '玉子' }), OPTIONS)).toEqual({ ok: true, allergies: [{ kind: 'option', value: '卵' }] });
    expect(allergyPayload(draft({ picked: ['えび'], otherOn: true, otherText: '海老' }), OPTIONS)).toEqual({ ok: true, allergies: [{ kind: 'option', value: 'えび' }] });
    // 勝手に区切ったり、近い候補へ置き換えたりしない
    expect(allergyPayload(draft({ otherOn: true, otherText: '卵と乳' }), OPTIONS)).toEqual({ ok: true, allergies: [{ kind: 'other', value: '卵と乳' }] });
  });
  it('32個を超えると送らない', () => {
    const many = Array.from({ length: 33 }, (_, i) => `食材${i}`);
    expect(allergyPayload(draft({ picked: many }), many)).toEqual({ ok: false, problem: 'アレルギーは32個まで選べます' });
  });
});

describe('候補の変更で断られたか', () => {
  it('400 で allergies の欄を指した時だけ真', () => {
    expect(allergyRejected({ status: 400, body: { fields: { allergies: ['invalid'] } } })).toBe(true);
    expect(allergyRejected({ status: 400, body: { fields: { allergyNote: ['x'] } } })).toBe(false);
    expect(allergyRejected({ status: 409, body: { fields: { allergies: [] } } })).toBe(false);
    expect(allergyRejected({ status: 400, fields: { allergies: 'x' }, body: {} })).toBe(true);
    expect(allergyRejected(new Error('network'))).toBe(false);
    expect(allergyRejected(null)).toBe(false);
  });
});
