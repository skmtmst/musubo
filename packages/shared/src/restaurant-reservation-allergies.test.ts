import { describe, expect, it } from 'vitest';
import { pickRestaurantReservationAllergies, restaurantReservationAllergyAnswer, restaurantReservationAllergyLabels, validateRestaurantReservationAllergies } from './restaurant-reservation-allergies.js';
import { restaurantReservationAnswerError } from './restaurant-reservation-form.js';

describe('予約のアレルギー', () => {
  it('共通候補と予約だけのその他を区別して扱う', () => {
    const result = validateRestaurantReservationAllergies([{ kind: 'option', value: '卵' }, { kind: 'other', value: ' キウイ ' }], ['卵', '乳']);
    expect(result).toEqual({ ok: true, values: [{ kind: 'option', value: '卵' }, { kind: 'other', value: 'キウイ' }] });
    if (result.ok) expect(restaurantReservationAllergyLabels(result.values)).toEqual(['卵', 'その他：キウイ']);
  });
  it('候補外を共通候補として送れず、不正な値や重複を受け付けない', () => {
    for (const input of [[{ kind: 'option', value: 'キウイ' }], [{ kind: 'other', value: ' ' }], [{ kind: 'other', value: 'x' }, { kind: 'other', value: 'x' }], '卵']) {
      expect(validateRestaurantReservationAllergies(input, ['卵'])).toEqual({ ok: false });
    }
  });
  it('長い既存の自由記述だけを、その他として保てる', () => {
    const value = '古'.repeat(201);
    expect(validateRestaurantReservationAllergies([{kind:'other',value}], [], value)).toEqual({ok:true,values:[{kind:'other',value}]});
    expect(validateRestaurantReservationAllergies([{kind:'other',value}], [], '別の記述')).toEqual({ok:false});
    expect(validateRestaurantReservationAllergies([{kind:'other',value}], [], undefined, [value])).toEqual({ok:true,values:[{kind:'other',value}]});
  });
});

it('同じ食材が選択とその他の両方にあっても1件にする',()=>{
 expect(validateRestaurantReservationAllergies([{kind:'option',value:'えび'},{kind:'other',value:'海老'}],['えび'])).toEqual({ok:true,values:[{kind:'option',value:'えび'}]});
});

describe('選び直しの決まり（管理画面とお客さまの画面で同じ）', () => {
  const opt = (value: string) => ({ kind: 'option' as const, value });
  it('「なし」を新しく選ぶと「なし」だけになり、ほかを選ぶと「なし」が外れる', () => {
    expect(pickRestaurantReservationAllergies([opt('卵'), opt('乳')], [opt('卵'), opt('乳'), opt('なし')])).toEqual([opt('なし')]);
    expect(pickRestaurantReservationAllergies([opt('なし')], [opt('なし'), opt('卵')])).toEqual([opt('卵')]);
    expect(pickRestaurantReservationAllergies([], [opt('なし')])).toEqual([opt('なし')]);
  });
  it('同じ物は1つにし、全部外すと空に戻れる', () => {
    expect(pickRestaurantReservationAllergies([opt('卵')], [opt('卵'), opt('卵')])).toEqual([opt('卵')]);
    expect(pickRestaurantReservationAllergies([opt('卵')], [])).toEqual([]);
  });
});

describe('お客さまに見せる予約のアレルギー', () => {
  it('答えていない時は未回答のまま（「なし」と見せない）', () => {
    expect(restaurantReservationAllergyAnswer({})).toEqual({ state: 'unset', text: null });
    expect(restaurantReservationAllergyAnswer({ allergies: [], allergyNote: '  ' })).toEqual({ state: 'unset', text: null });
  });
  it('「なし」と選んだ物を区別し、そのほかは「その他：」を付ける', () => {
    expect(restaurantReservationAllergyAnswer({ allergies: [{ kind: 'option', value: 'なし' }] })).toEqual({ state: 'none', text: 'なし' });
    expect(restaurantReservationAllergyAnswer({ allergies: [{ kind: 'option', value: '卵' }, { kind: 'other', value: 'キウイ' }] })).toEqual({ state: 'present', text: '卵、その他：キウイ' });
  });
  it('前に文字で入った答えは書き換えずにそのまま見せる', () => {
    expect(restaurantReservationAllergyAnswer({ allergyNote: '甲殻類全般（えびは少量なら可）' })).toEqual({ state: 'present', text: '甲殻類全般（えびは少量なら可）' });
    expect(restaurantReservationAllergyAnswer({ allergyNote: '特になし' })).toEqual({ state: 'present', text: '特になし' });
    expect(restaurantReservationAllergyAnswer({ allergyNote: 'なし' })).toEqual({ state: 'none', text: 'なし' });
  });
});

describe('必須のアレルギーの確かめ（画面とサーバーで同じ関数）', () => {
  const form = (required: boolean, enabled = true) => ({ title: '', completionMessage: '', fields: [{ id: 'allergy' as const, label: 'アレルギー', enabled, required }] });
  it('選んだ形を渡した時は、選んでいなければ「選んでください」', () => {
    expect(restaurantReservationAnswerError(form(true), { allergies: [] })).toBe('アレルギーを選んでください');
    expect(restaurantReservationAnswerError(form(true), { allergies: null })).toBe('アレルギーを選んでください');
    expect(restaurantReservationAnswerError(form(true), { allergies: [{ kind: 'option', value: 'なし' }] })).toBeNull();
    expect(restaurantReservationAnswerError(form(false), { allergies: [] })).toBeNull();
    expect(restaurantReservationAnswerError(form(true, false), { allergies: [] })).toBeNull();
  });
  it('選んだ形を渡した時は、古い文字の欄を見ない（長いそのほかでも文字数で落とさない）', () => {
    expect(restaurantReservationAnswerError(form(true), { allergies: [{ kind: 'other', value: '古'.repeat(300) }], allergyNote: '' })).toBeNull();
  });
  it('古い画面が文字で送った時は今までどおり「入れてください」', () => {
    expect(restaurantReservationAnswerError(form(true), { allergyNote: '' })).toBe('アレルギーを入れてください');
    expect(restaurantReservationAnswerError(form(true), { allergyNote: '卵' })).toBeNull();
  });
});
