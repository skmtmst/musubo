import { describe, expect, it } from 'vitest';
import { mergeRestaurantReservationAllergies, pickRestaurantReservationAllergies, restaurantReservationAllergiesNeedOptions, restaurantReservationAllergyAnswer, restaurantReservationAllergyKeys, restaurantReservationAllergyLabels, restaurantReservationOtherProblem, restaurantReservationAllergiesFromNote, restaurantReservationAllergyShapeOk, validateRestaurantReservationAllergies } from './restaurant-reservation-allergies.js';
import { restaurantReservationAnswerError } from './restaurant-reservation-form.js';
import { classifyAllergy } from './allergy-state.js';

describe('予約のアレルギー', () => {
  it('共通候補と予約だけのその他を区別して扱う', () => {
    const result = validateRestaurantReservationAllergies([{ kind: 'option', value: '卵' }, { kind: 'other', value: ' キウイ ' }], ['卵', '乳']);
    expect(result).toEqual({ ok: true, values: [{ kind: 'option', value: '卵' }, { kind: 'other', value: 'キウイ' }] });
    if (result.ok) expect(restaurantReservationAllergyLabels(result.values)).toEqual(['卵', 'その他：キウイ']);
  });
  it('候補外を共通候補として送れず、不正な値や重複を受け付けない', () => {
    for (const input of [[{ kind: 'option', value: 'キウイ' }], [{ kind: 'other', value: ' ' }], [{ kind: 'other', value: '…' }], '卵', [{ kind: 'option' }], [{ kind: 'x', value: '卵' }]]) {
      expect(validateRestaurantReservationAllergies(input, ['卵'])).toMatchObject({ ok: false });
    }
  });
  it('長い既存の自由記述だけを、その他として保てる', () => {
    const value = '古'.repeat(201);
    expect(validateRestaurantReservationAllergies([{kind:'other',value}], [], value)).toEqual({ok:true,values:[{kind:'other',value}]});
    expect(validateRestaurantReservationAllergies([{kind:'other',value}], [], '別の記述')).toMatchObject({ok:false,reason:'other_text'});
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
    expect(restaurantReservationAllergyAnswer({ allergyNote: '卵なし' })).toEqual({ state: 'present', text: '卵なし' });
    expect(restaurantReservationAllergyAnswer({ allergyNote: '特になし' })).toEqual({ state: 'none', text: 'なし' });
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

describe('「なし」はほかと一緒に入れられない（全部の入口が通る関数）', () => {
  it('「なし」と品目を一緒に送ると、理由を分けて断る', () => {
    expect(validateRestaurantReservationAllergies([{ kind: 'option', value: 'なし' }, { kind: 'option', value: 'えび' }], ['えび'])).toEqual({ ok: false, reason: 'none_with_others', message: '「なし」とほかのアレルギーは一緒に選べません' });
    expect(validateRestaurantReservationAllergies([{ kind: 'option', value: 'なし' }, { kind: 'other', value: 'キウイ' }], ['えび'])).toMatchObject({ ok: false, reason: 'none_with_others' });
  });
  it('自由に書いた「なし」の言い方は「なし」に整え、ほかと一緒なら同じ排他で断る', () => {
    expect(validateRestaurantReservationAllergies([{ kind: 'other', value: '無し' }], [])).toEqual({ ok: true, values: [{ kind: 'option', value: 'なし' }] });
    expect(validateRestaurantReservationAllergies([{ kind: 'other', value: '特になし。' }], [])).toEqual({ ok: true, values: [{ kind: 'option', value: 'なし' }] });
    expect(validateRestaurantReservationAllergies([{ kind: 'option', value: 'えび' }, { kind: 'other', value: 'なしです' }], ['えび'])).toMatchObject({ ok: false, reason: 'none_with_others' });
  });
  it('「卵なし」「えび以外なし」は「なし」にせず、そのほかとして残す（注意が出る）', () => {
    for (const value of ['卵なし', 'えび以外なし', 'なし、えびは少量なら可', 'ナシ']) {
      expect(validateRestaurantReservationAllergies([{ kind: 'other', value }], [])).toEqual({ ok: true, values: [{ kind: 'other', value }] });
      expect(classifyAllergy([{ kind: 'other', value }]).state).toBe('present');
    }
  });
  it('同じ品目は整えた後の文字が同じ時だけ1つにする。似ているだけの物はまとめない', () => {
    expect(validateRestaurantReservationAllergies([{ kind: 'option', value: 'えび' }, { kind: 'other', value: '海老' }], ['えび'])).toEqual({ ok: true, values: [{ kind: 'option', value: 'えび' }] });
    expect(validateRestaurantReservationAllergies([{ kind: 'other', value: 'x' }, { kind: 'other', value: 'x' }], [])).toEqual({ ok: true, values: [{ kind: 'other', value: 'x' }] });
    expect(validateRestaurantReservationAllergies([{ kind: 'option', value: 'えび' }, { kind: 'other', value: '甲殻類' }, { kind: 'other', value: 'えびせん' }], ['えび'])).toEqual({ ok: true, values: [{ kind: 'option', value: 'えび' }, { kind: 'other', value: '甲殻類' }, { kind: 'other', value: 'えびせん' }] });
    expect(mergeRestaurantReservationAllergies([{ kind: 'option', value: 'えび' }], [{ kind: 'other', value: 'えび' }])).toEqual({ ok: true, values: [{ kind: 'option', value: 'えび' }] });
  });
  it('前の画面の文字は区切らずに整える（決めた言い方だけ「なし」）', () => {
    expect(restaurantReservationAllergiesFromNote('無し')).toEqual([{ kind: 'option', value: 'なし' }]);
    expect(restaurantReservationAllergiesFromNote(' 卵、えび ')).toEqual([{ kind: 'other', value: '卵、えび' }]);
    expect(restaurantReservationAllergiesFromNote('卵なし')).toEqual([{ kind: 'other', value: '卵なし' }]);
    expect(restaurantReservationAllergiesFromNote('  ')).toEqual([]);
  });
  it('入力の形だけを確かめる', () => {
    expect(restaurantReservationAllergyShapeOk([])).toBe(true);
    expect(restaurantReservationAllergyShapeOk([{ kind: 'option', value: '卵' }])).toBe(true);
    for (const bad of ['卵', null, {}, [null], [{ kind: 'x', value: '卵' }], [{ kind: 'other', value: 1 }], Array.from({ length: 33 }, () => ({ kind: 'other', value: 'x' }))]) expect(restaurantReservationAllergyShapeOk(bad)).toBe(false);
  });
  it('候補に無い物を候補として送った時だけ「候補が変わった」の理由にする', () => {
    expect(validateRestaurantReservationAllergies([{ kind: 'option', value: 'キウイ' }], ['卵'])).toMatchObject({ ok: false, reason: 'option_unavailable' });
    expect(validateRestaurantReservationAllergies([{ kind: 'other', value: 'その他：' }], ['卵'])).toMatchObject({ ok: false, reason: 'other_text', message: 'そのほかのアレルギーを書いてください' });
  });
  it('お店の記録に「なし」を足すと止め、お店の「なし」に品目を足すと品目を残す', () => {
    expect(mergeRestaurantReservationAllergies([{ kind: 'option', value: 'えび' }], [{ kind: 'option', value: 'なし' }])).toEqual({ ok: false, reason: 'none_with_others', message: 'お店に「えび」の記録があるため、「なし」は選べません' });
    expect(mergeRestaurantReservationAllergies([{ kind: 'option', value: 'なし' }], [{ kind: 'option', value: '卵' }])).toEqual({ ok: true, values: [{ kind: 'option', value: '卵' }] });
    expect(mergeRestaurantReservationAllergies([], [{ kind: 'option', value: 'なし' }])).toEqual({ ok: true, values: [{ kind: 'option', value: 'なし' }] });
  });
  it('前に両方入った記録は書き換えず、品目だけを見せて「あり」として扱う', () => {
    const both = [{ kind: 'option' as const, value: 'なし' }, { kind: 'option' as const, value: 'えび' }];
    expect(restaurantReservationAllergyLabels(both)).toEqual(['えび']);
    expect(restaurantReservationAllergyAnswer({ allergies: both })).toEqual({ state: 'present', text: 'えび' });
  });
});

describe('「そのほか」の空・長さは、整えた後の文字で数える（画面とサーバーで同じ）', () => {
  it('「その他：」だけは空、㍿は整えると4文字として数える', () => {
    expect(restaurantReservationOtherProblem('その他：')).toBe('そのほかのアレルギーを書いてください');
    expect(restaurantReservationOtherProblem('㍿'.repeat(25))).toBeNull();
    expect(restaurantReservationOtherProblem('㍿'.repeat(26))).toBe('そのほかのアレルギーは100文字以内で書いてください');
    expect(restaurantReservationOtherProblem('卵' + '😀'.repeat(99))).toBeNull();
    expect(validateRestaurantReservationAllergies([{ kind: 'other', value: '卵' + '😀'.repeat(99) }], [])).toMatchObject({ ok: true });
    // 文字も数字も無い物は読み取れないので断る
    expect(restaurantReservationOtherProblem('😀😀')).toBe('そのほかのアレルギーは文字で書いてください');
  });
});

describe('答えの中身の比べ方', () => {
  it('候補か「そのほか」か・表記ゆれ・並び順の違いは同じと見る。減った・増えた・空は違う', () => {
    expect(restaurantReservationAllergyKeys([{ value: 'えび' }, { value: '卵' }])).toEqual(restaurantReservationAllergyKeys([{ value: '玉子' }, { value: '海老' }]));
    expect(restaurantReservationAllergyKeys([{ value: 'えび' }, { value: '卵' }])).not.toEqual(restaurantReservationAllergyKeys([{ value: '卵' }]));
    expect(restaurantReservationAllergyKeys([])).toEqual([]);
    expect(restaurantReservationAllergyKeys(null)).toEqual([]);
    // 文字だけの古い記録は見せる時の区切りで分けて比べる（「その他：」も外す）
    expect(restaurantReservationAllergyKeys('えび、卵')).toEqual(restaurantReservationAllergyKeys([{ value: '卵' }, { value: 'えび' }]));
    expect(restaurantReservationAllergyKeys('卵、その他：キウイ')).toEqual(restaurantReservationAllergyKeys([{ value: '卵' }, { value: 'キウイ' }]));
    expect(restaurantReservationAllergyKeys('  ')).toEqual([]);
  });
  it('候補の一覧が要るのは、「なし」以外を候補として選んだ時だけ', () => {
    expect(restaurantReservationAllergiesNeedOptions([{ kind: 'other', value: '卵' }, { kind: 'option', value: 'なし' }])).toBe(false);
    expect(restaurantReservationAllergiesNeedOptions([{ kind: 'option', value: '卵' }])).toBe(true);
  });
});
