import { describe, expect, it } from 'vitest';
import { mergeRestaurantReservationAllergies, pickRestaurantReservationAllergies, resolveRestaurantReservationAllergyNotice, restaurantReservationAllergiesNeedOptions, restaurantReservationAllergyAnswer, sameRestaurantReservationAllergyAnswer, restaurantReservationAllergyLabels, restaurantReservationOtherProblem, restaurantReservationAllergiesFromNote, restaurantReservationAllergiesNoneWithOthers, restaurantReservationAllergyShapeOk, validateRestaurantReservationAllergies, type FriendAllergyReadStatus, type RestaurantReservationAllergy } from './restaurant-reservation-allergies.js';
import { restaurantReservationAnswerError } from './restaurant-reservation-form.js';
import { ALLERGY_NONE_WORDS, ALLERGY_TEXT_MAX, allergenIdentity, allergyTextLength, classifyAllergy, sameAllergen } from './allergy-state.js';
import { validateAllergyValues } from './fixed-friend-fields.js';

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
    expect(validateRestaurantReservationAllergies([{ kind: 'option', value: 'なし' }, { kind: 'option', value: 'えび' }], ['えび'])).toEqual({ ok: false, reason: 'none_with_others', message: '「アレルギーなし」とほかのアレルギーは一緒に選べません' });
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
  it('お店の記録に「なし」を足すと止め、お店の「なし」に品目を足すと、お店の記録も品目も残す（品目ありとして見せる）', () => {
    expect(mergeRestaurantReservationAllergies([{ kind: 'option', value: 'えび' }], [{ kind: 'option', value: 'なし' }])).toEqual({ ok: false, reason: 'none_with_others', message: 'お店に「えび」の記録があるため、「アレルギーなし」は選べません' });
    expect(mergeRestaurantReservationAllergies([{ kind: 'option', value: 'なし' }], [{ kind: 'option', value: '卵' }])).toEqual({ ok: true, values: [{ kind: 'option', value: 'なし' }, { kind: 'option', value: '卵' }] });
    expect(restaurantReservationAllergyLabels([{ kind: 'option', value: 'なし' }, { kind: 'option', value: '卵' }])).toEqual(['卵']);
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
    const same = sameRestaurantReservationAllergyAnswer;
    expect(same([{ value: 'えび' }, { value: '卵' }], [{ value: '玉子' }, { value: '海老' }])).toBe(true);
    expect(same([{ value: 'えび' }, { value: '卵' }], [{ value: '卵' }])).toBe(false);
    expect(same([{ value: '卵' }], [{ value: 'えび' }, { value: '卵' }])).toBe(false);
    expect(same([], null)).toBe(true);
    expect(same([{ value: 'なし' }], [])).toBe(false);
    // 文字だけの古い記録は見せる時の区切りで分けて比べる（「その他：」も外す）
    expect(same('えび、卵', [{ value: '卵' }, { value: 'えび' }])).toBe(true);
    expect(same('卵、その他：キウイ', [{ value: '卵' }, { value: 'キウイ' }])).toBe(true);
    expect(same('  ', [])).toBe(true);
    // 「なし」と梨の「ナシ」は別の答え
    expect(same([{ value: 'なし' }], [{ value: 'ナシ' }])).toBe(false);
    expect(same('無し', [{ value: 'ﾅｼ' }])).toBe(false);
  });
  it.each(['ナシ', 'ﾅｼ', 'えび'])('お店の「なし」に %s が足された記録：同じ送り直しは同じ、違う品目・「なし」は違う', (item) => {
    const merged = mergeRestaurantReservationAllergies([{ kind: 'option', value: 'なし' }], [{ kind: 'other', value: item }]);
    expect(merged.ok).toBe(true);
    const saved = merged.ok ? merged.values : [];
    expect(saved.map(entry => entry.value)).toEqual(['なし', item]);
    expect(sameRestaurantReservationAllergyAnswer([{ value: item }], saved)).toBe(true);
    // 対照：違う品目・品目を足した・「なし」だけは、今までどおり違う
    expect(sameRestaurantReservationAllergyAnswer([{ value: '卵' }], saved)).toBe(false);
    expect(sameRestaurantReservationAllergyAnswer([{ value: item }, { value: '卵' }], saved)).toBe(false);
    expect(sameRestaurantReservationAllergyAnswer([{ value: 'なし' }], saved)).toBe(false);
    // 文字の写し（「その他：ナシ」など）でも同じ
    expect(sameRestaurantReservationAllergyAnswer([{ value: item }], restaurantReservationAllergyLabels(saved).join('、'))).toBe(true);
  });
  it('単独の「なし」と品目は、保存済みの側でも区別する', () => {
    expect(sameRestaurantReservationAllergyAnswer([{ value: 'ナシ' }], [{ value: 'なし' }])).toBe(false);
    expect(sameRestaurantReservationAllergyAnswer([{ value: 'なし' }], [{ value: 'ナシ' }])).toBe(false);
    expect(sameRestaurantReservationAllergyAnswer([{ value: '無し' }], [{ value: 'なし' }])).toBe(true);
  });
  it('送った側の「なし」と品目の混在は断る（保存済みが混在でも同じとは見ない）', () => {
    expect(restaurantReservationAllergiesNoneWithOthers([{ value: 'なし' }, { value: 'ナシ' }])).toMatchObject({ ok: false, reason: 'none_with_others' });
    expect(restaurantReservationAllergiesNoneWithOthers([{ value: 'えび' }, { value: '無し' }])).toMatchObject({ ok: false, reason: 'none_with_others' });
    expect(restaurantReservationAllergiesNoneWithOthers([{ value: 'なし' }])).toBeNull();
    expect(restaurantReservationAllergiesNoneWithOthers([{ value: 'ナシ' }, { value: 'えび' }])).toBeNull();
    expect(sameRestaurantReservationAllergyAnswer([{ value: 'なし' }, { value: 'えび' }], [{ value: 'なし' }, { value: 'えび' }])).toBe(false);
  });
  it('候補の一覧が要るのは、「なし」以外を候補として選んだ時だけ', () => {
    expect(restaurantReservationAllergiesNeedOptions([{ kind: 'other', value: '卵' }, { kind: 'option', value: 'なし' }])).toBe(false);
    expect(restaurantReservationAllergiesNeedOptions([{ kind: 'option', value: '卵' }])).toBe(true);
  });
});

/*
 * 総当たり：分類の一覧（「なし」の言い方の全部）× 品目（梨の「ナシ」「ﾅｼ」・文の中の「なし」・表記ゆれを含む）。
 * 足し合わせ・排他・重複・送り直しの4つが同じ見分け（種類→整えた後の文字）を通り、種類が違う組を同じと見ないことを守る。
 */
describe('「なし」と品目の総当たり', () => {
  const NONES = [...ALLERGY_NONE_WORDS, 'ＮＯＮＥ', '特に なし。', '無し！'];
  const ITEMS = ['ナシ', 'ﾅｼ', '梨', 'なし（梨）', '卵なし', 'えび以外なし', 'なしではない', '卵', '玉子', 'たまご', 'えび', '海老', 'エビ', 'えびせん', '甲殻類', 'そば', 'キウイ', 'No.5', 'ノン'];
  const ALL = [...NONES, ...ITEMS];
  const kindOf = (value: string) => allergenIdentity(value)?.kind;
  it('一覧の分類：なしの言い方は全部「なし」、品目は全部「品目」', () => {
    expect(NONES.filter(value => kindOf(value) !== 'none')).toEqual([]);
    expect(ITEMS.filter(value => kindOf(value) !== 'item')).toEqual([]);
  });
  it('種類が違う組を同じと見る組は0件（ほかの言い方でも衝突しない）', () => {
    const collisions = ALL.flatMap(a => ALL.filter(b => kindOf(a) !== kindOf(b) && sameAllergen(a, b)).map(b => [a, b]));
    expect(collisions).toEqual([]);
  });
  it.each(ALL)('%s と全部の組で、排他・重複・足し合わせ・送り直しが同じ見分けに従う', (a) => {
    for (const b of ALL) {
      const ka = kindOf(a), kb = kindOf(b), same = sameAllergen(a, b);
      const pair = [a, b];
      // 排他と重複（同じ送信に2つ）
      const validated = validateRestaurantReservationAllergies([{ kind: 'other', value: a }, { kind: 'other', value: b }], []);
      if (ka !== kb) expect([pair, validated]).toMatchObject([pair, { ok: false, reason: 'none_with_others' }]);
      else expect([pair, validated.ok && validated.values.length]).toEqual([pair, same ? 1 : 2]);
      // 足し合わせ（お店の記録 a に、お客さまの b）
      const merged = mergeRestaurantReservationAllergies([{ kind: 'other', value: a }], [{ kind: 'other', value: b }]);
      if (ka === 'item' && kb === 'none') expect([pair, merged]).toMatchObject([pair, { ok: false, reason: 'none_with_others' }]);
      else {
        expect([pair, merged.ok]).toEqual([pair, true]);
        const values = merged.ok ? merged.values.map(item => item.value) : [];
        // お店の記録は消さない。お客さまの品目も残る（同じ物なら1つ）
        expect([pair, values[0], values.length]).toEqual([pair, a, same ? 1 : 2]);
        if (kb === 'item') expect([pair, classifyAllergy(merged.ok ? merged.values : []).state]).toEqual([pair, 'present']);
        // 足した後の記録へ、初回と同じ答えを送り直す（応答が切れた時の再送）：お店の記録が「なし」か同じ物なら同じ。
        // お店の品目に別の品目を足した記録は、品目の数が違うので今までどおり違う。
        expect([pair, sameRestaurantReservationAllergyAnswer([{ value: b }], merged.ok ? merged.values : [])]).toEqual([pair, ka === 'none' || same]);
      }
      // 送り直しの比べ
      expect([pair, sameRestaurantReservationAllergyAnswer([{ value: a }], [{ value: b }])]).toEqual([pair, same]);
      if (ka !== kb) expect([pair, same]).toEqual([pair, false]);
    }
  });
});

/*
 * 文字数の決まり（全部の口で同じ）：NFKC でそろえ、両端の空白と「その他：」を除く本文を1文字ずつ数えて100文字まで。
 * 予約の「そのほか」・フォームの検証と友だち情報と候補（validateAllergyValues）・予約の確かめが同じ結果になることを守る。
 */
describe('アレルギーの文字数の決まり', () => {
  const a = (n: number) => 'あ'.repeat(n);
  const CASES: [string, string, number][] = [
    ['ちょうど100', a(100), 100], ['101', a(101), 101],
    ['「その他：」＋100', `その他：${a(100)}`, 100], ['「その他:」（半角）＋100', `その他:${a(100)}`, 100], ['「その他：」＋101', `その他：${a(101)}`, 101],
    ['98文字＋「…」', `${a(98)}…`, 101], ['97文字＋「…」', `${a(97)}…`, 100],
    ['97文字＋「㈱」', `${a(97)}㈱`, 100], ['98文字＋「㈱」', `${a(98)}㈱`, 101],
    ['98文字＋「℃」', `${a(98)}℃`, 100], ['99文字＋「℃」', `${a(99)}℃`, 101],
    ['絵文字（あ＋99）', `あ${'😀'.repeat(99)}`, 100], ['絵文字（あ＋100）', `あ${'😀'.repeat(100)}`, 101],
    ['「ｶﾞ」×100', 'ｶﾞ'.repeat(100), 100], ['「ｶﾞ」×101', 'ｶﾞ'.repeat(101), 101],
    ['前後の空白', `  ${a(100)}  `, 100],
  ];
  it.each(CASES)('%s：数え方と、3つの口の結果が同じ', (_name, value, length) => {
    const ok = length <= ALLERGY_TEXT_MAX;
    expect(allergyTextLength(value)).toBe(length);
    expect(restaurantReservationOtherProblem(value) === null).toBe(ok);
    expect(validateAllergyValues([value]).ok).toBe(ok);
    expect(validateRestaurantReservationAllergies([{ kind: 'other', value }], []).ok).toBe(ok);
  });
  it('保存済みで決まりを超える値は、変えていなければ通す（ほかの新しい超過は断る）', () => {
    const saved = `${a(98)}…`;
    expect(validateAllergyValues([saved, '卵'], { keep: [saved] }).ok).toBe(true);
    expect(validateAllergyValues([saved], { keep: JSON.stringify([saved]) }).ok).toBe(true);
    expect(validateAllergyValues([saved, a(101)], { keep: [saved] }).ok).toBe(false);
    expect(validateAllergyValues([`${saved}い`], { keep: [saved] }).ok).toBe(false);
    expect(validateAllergyValues([saved]).ok).toBe(false);
  });
});

describe('3画面と盤の注意判定（予約×友だち情報×控え×コース重なりの全72通り＋表記ゆれ統合）', () => {
  type ReservationCase = 'unset' | 'none' | 'present';
  type FriendCase = 'empty' | 'none' | 'present' | 'unreadable';
  type SnapshotCase = 'empty' | 'none' | 'present';
  const RESERVATION_INPUT: Record<ReservationCase, RestaurantReservationAllergy[]> = {
    unset: [],
    none: [{ kind: 'option', value: 'なし' }],
    present: [{ kind: 'option', value: 'えび' }, { kind: 'option', value: '卵' }],
  };
  const FRIEND_INPUT: Record<FriendCase, { status: FriendAllergyReadStatus; value: unknown }> = {
    empty: { status: 'ready', value: null },
    none: { status: 'ready', value: '["なし"]' },
    present: { status: 'ready', value: '["海老","そば"]' },
    unreadable: { status: 'unreadable', value: null },
  };
  const SNAPSHOT_INPUT: Record<SnapshotCase, unknown> = {
    empty: null,
    none: ['なし'],
    present: ['海老', 'くるみ'],
  };
  const COURSES = {
    noOverlap: ['かに', '落花生'],
    overlap: ['海老'],
  } as const;

  const BASE_MATRIX: Array<{
    reservation: ReservationCase;
    friend: FriendCase;
    overlap: boolean;
    expectedKind: 'danger' | 'friend_caution' | 'unreadable' | 'none' | 'unset';
    expectedCombined: string[];
    expectedOverlap: string[];
    expectedSources: Array<[string, string, string]>;
    expectedCaution: string | null;
    expectedUnreadable: string | null;
    expectedToday: boolean;
  }> = [
    // 予約 = 未回答
    { reservation: 'unset', friend: 'empty', overlap: false, expectedKind: 'unset', expectedCombined: [], expectedOverlap: [], expectedSources: [], expectedCaution: null, expectedUnreadable: null, expectedToday: false },
    { reservation: 'unset', friend: 'empty', overlap: true, expectedKind: 'unset', expectedCombined: [], expectedOverlap: [], expectedSources: [], expectedCaution: null, expectedUnreadable: null, expectedToday: false },
    { reservation: 'unset', friend: 'none', overlap: false, expectedKind: 'none', expectedCombined: [], expectedOverlap: [], expectedSources: [['友だち', '友だち情報', 'なし']], expectedCaution: null, expectedUnreadable: null, expectedToday: false },
    { reservation: 'unset', friend: 'none', overlap: true, expectedKind: 'none', expectedCombined: [], expectedOverlap: [], expectedSources: [['友だち', '友だち情報', 'なし']], expectedCaution: null, expectedUnreadable: null, expectedToday: false },
    { reservation: 'unset', friend: 'present', overlap: false, expectedKind: 'danger', expectedCombined: ['えび', 'そば'], expectedOverlap: [], expectedSources: [['友だち', '友だち情報', 'えび・そば']], expectedCaution: null, expectedUnreadable: null, expectedToday: true },
    { reservation: 'unset', friend: 'present', overlap: true, expectedKind: 'danger', expectedCombined: ['えび', 'そば'], expectedOverlap: ['えび'], expectedSources: [['友だち', '友だち情報', 'えび・そば']], expectedCaution: null, expectedUnreadable: null, expectedToday: true },
    { reservation: 'unset', friend: 'unreadable', overlap: false, expectedKind: 'unreadable', expectedCombined: [], expectedOverlap: [], expectedSources: [], expectedCaution: null, expectedUnreadable: '友だち情報を確認できません', expectedToday: true },
    { reservation: 'unset', friend: 'unreadable', overlap: true, expectedKind: 'unreadable', expectedCombined: [], expectedOverlap: [], expectedSources: [], expectedCaution: null, expectedUnreadable: '友だち情報を確認できません', expectedToday: true },
    // 予約 = なし
    { reservation: 'none', friend: 'empty', overlap: false, expectedKind: 'none', expectedCombined: [], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'なし']], expectedCaution: null, expectedUnreadable: null, expectedToday: false },
    { reservation: 'none', friend: 'empty', overlap: true, expectedKind: 'none', expectedCombined: [], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'なし']], expectedCaution: null, expectedUnreadable: null, expectedToday: false },
    { reservation: 'none', friend: 'none', overlap: false, expectedKind: 'none', expectedCombined: [], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'なし']], expectedCaution: null, expectedUnreadable: null, expectedToday: false },
    { reservation: 'none', friend: 'none', overlap: true, expectedKind: 'none', expectedCombined: [], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'なし']], expectedCaution: null, expectedUnreadable: null, expectedToday: false },
    { reservation: 'none', friend: 'present', overlap: false, expectedKind: 'friend_caution', expectedCombined: ['えび', 'そば'], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'なし']], expectedCaution: '友だち情報には えび・そば の登録があります', expectedUnreadable: null, expectedToday: true },
    { reservation: 'none', friend: 'present', overlap: true, expectedKind: 'friend_caution', expectedCombined: ['えび', 'そば'], expectedOverlap: ['えび'], expectedSources: [['予約', '予約で答えた', 'なし']], expectedCaution: '友だち情報には えび・そば の登録があります', expectedUnreadable: null, expectedToday: true },
    { reservation: 'none', friend: 'unreadable', overlap: false, expectedKind: 'unreadable', expectedCombined: [], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'なし']], expectedCaution: null, expectedUnreadable: '友だち情報を確認できません', expectedToday: true },
    { reservation: 'none', friend: 'unreadable', overlap: true, expectedKind: 'unreadable', expectedCombined: [], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'なし']], expectedCaution: null, expectedUnreadable: '友だち情報を確認できません', expectedToday: true },
    // 予約 = 品目（えび・卵）× 友だち = 品目（海老・そば → えび重複統合）
    { reservation: 'present', friend: 'empty', overlap: false, expectedKind: 'danger', expectedCombined: ['えび', '卵'], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'えび・卵']], expectedCaution: null, expectedUnreadable: null, expectedToday: true },
    { reservation: 'present', friend: 'empty', overlap: true, expectedKind: 'danger', expectedCombined: ['えび', '卵'], expectedOverlap: ['えび'], expectedSources: [['予約', '予約で答えた', 'えび・卵']], expectedCaution: null, expectedUnreadable: null, expectedToday: true },
    { reservation: 'present', friend: 'none', overlap: false, expectedKind: 'danger', expectedCombined: ['えび', '卵'], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'えび・卵']], expectedCaution: null, expectedUnreadable: null, expectedToday: true },
    { reservation: 'present', friend: 'none', overlap: true, expectedKind: 'danger', expectedCombined: ['えび', '卵'], expectedOverlap: ['えび'], expectedSources: [['予約', '予約で答えた', 'えび・卵']], expectedCaution: null, expectedUnreadable: null, expectedToday: true },
    { reservation: 'present', friend: 'present', overlap: false, expectedKind: 'danger', expectedCombined: ['えび', '卵', 'そば'], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'えび・卵'], ['友だち', '友だち情報', 'えび・そば']], expectedCaution: null, expectedUnreadable: null, expectedToday: true },
    { reservation: 'present', friend: 'present', overlap: true, expectedKind: 'danger', expectedCombined: ['えび', '卵', 'そば'], expectedOverlap: ['えび'], expectedSources: [['予約', '予約で答えた', 'えび・卵'], ['友だち', '友だち情報', 'えび・そば']], expectedCaution: null, expectedUnreadable: null, expectedToday: true },
    { reservation: 'present', friend: 'unreadable', overlap: false, expectedKind: 'danger', expectedCombined: ['えび', '卵'], expectedOverlap: [], expectedSources: [['予約', '予約で答えた', 'えび・卵']], expectedCaution: null, expectedUnreadable: '友だち情報を確認できません', expectedToday: true },
    { reservation: 'present', friend: 'unreadable', overlap: true, expectedKind: 'danger', expectedCombined: ['えび', '卵'], expectedOverlap: ['えび'], expectedSources: [['予約', '予約で答えた', 'えび・卵']], expectedCaution: null, expectedUnreadable: '友だち情報を確認できません', expectedToday: true },
  ];

  const MATRIX = (['empty', 'none', 'present'] as const).flatMap((snapshot) =>
    BASE_MATRIX.map((base) => {
      // 予約が未回答で今の友だち情報が空または読めない時に、控えに品目がある時だけ控えを注意に出す
      if (
        snapshot === 'present'
        && base.reservation === 'unset'
        && (base.friend === 'empty' || base.friend === 'unreadable')
      ) {
        return {
          ...base,
          snapshot,
          expectedKind: 'danger' as const,
          expectedCombined: ['えび', 'くるみ'],
          expectedOverlap: base.overlap ? ['えび'] : [],
          expectedSources: [['控え', '予約時の控え', 'えび・くるみ']] as Array<[string, string, string]>,
          expectedCaution: null,
          expectedUnreadable: base.friend === 'unreadable' ? '友だち情報を確認できません' : null,
          expectedToday: true,
        };
      }
      return { ...base, snapshot };
    }),
  );

  it('72通りすべて漏れなく揃っている', () => {
    expect(MATRIX).toHaveLength(72);
    const keys = new Set(MATRIX.map(c => `${c.reservation}:${c.friend}:${c.snapshot}:${c.overlap}`));
    expect(keys.size).toBe(72);
  });

  it.each(MATRIX)(
    '予約=$reservation・友だち=$friend・控え=$snapshot・重なり=$overlap → $expectedKind',
    ({ reservation, friend, snapshot, overlap, expectedKind, expectedCombined, expectedOverlap, expectedSources, expectedCaution, expectedUnreadable, expectedToday }) => {
      const friendInput = FRIEND_INPUT[friend];
      const result = resolveRestaurantReservationAllergyNotice({
        allergies: RESERVATION_INPUT[reservation],
        friendAllergy: friendInput.value,
        friendAllergyStatus: friendInput.status,
        snapshotAllergy: SNAPSHOT_INPUT[snapshot],
        courseAllergens: overlap ? COURSES.overlap : COURSES.noOverlap,
        courseName: '秋の鹿肉コース',
      });
      expect(result.kind).toBe(expectedKind);
      expect(result.snapshotState).toBe(snapshot);
      expect(result.combinedValues).toEqual(expectedCombined);
      expect(result.boardValues).toEqual(expectedCombined);
      expect(result.courseOverlap).toEqual(expectedOverlap);
      expect(result.hasCourseOverlap).toBe(expectedOverlap.length > 0);
      expect(result.courseOverlapText).toBe(
        expectedOverlap.length > 0 ? `コースと重なり：${expectedOverlap.join('・')}（秋の鹿肉コース）` : null,
      );
      expect(result.sources.map(s => [s.shortLabel, s.longLabel, s.text])).toEqual(expectedSources);
      expect(result.friendCautionText).toBe(expectedCaution);
      expect(result.unreadableText).toBe(expectedUnreadable);
      expect(result.needsTodayNotice).toBe(expectedToday);
    },
  );
});

describe('お店が後から食事の情報を変えた予約', () => {
  const sources = (customerAnswer: readonly string[] | string | null | undefined, now: string | null, friendAllergy: string | null = null) => {
    const allergies = now?.split('、').map((value) => ({ kind: 'option' as const, value })) ?? [];
    const notice = resolveRestaurantReservationAllergyNotice({ allergies, customerAnswer, friendAllergy });
    return { kind: notice.kind, combined: notice.combinedValues, edited: notice.storeEdited, rows: notice.sources.map((item) => `${item.longLabel}：${item.text}`) };
  };
  it('足した品目だけを「お店で足した」に分け、最初の答えを残す', () => {
    expect(sources('卵', '卵、乳')).toEqual({ kind: 'danger', combined: ['卵', '乳'], edited: true, rows: ['予約で答えた：卵', 'お店で足した：乳'] });
    expect(sources(['卵', 'その他の、長い文'], '卵、乳').rows[0]).toBe('予約で答えた：卵・その他の、長い文');
    expect(sources('卵、えび', '卵、えび、乳').rows).toEqual(['予約で答えた：卵・えび', 'お店で足した：乳']);
    expect(sources(null, '乳')).toMatchObject({ kind: 'danger', rows: ['予約で答えた：未回答', 'お店で足した：乳'] });
    expect(sources('卵', '卵、乳', '["そば"]').rows).toEqual(['予約で答えた：卵', 'お店で足した：乳', '友だち情報：そば']);
  });
  it('答えを外した・置き換えた時は、今の内容を「お店で直した」で出し、注意は今の内容だけで判定する', () => {
    expect(sources('卵', null)).toEqual({ kind: 'unset', combined: [], edited: true, rows: ['予約で答えた：卵', 'お店で直した：未回答'] });
    expect(sources('卵', 'なし')).toMatchObject({ kind: 'none', rows: ['予約で答えた：卵', 'お店で直した：なし'] });
    expect(sources('卵', '乳')).toMatchObject({ kind: 'danger', combined: ['乳'], rows: ['予約で答えた：卵', 'お店で直した：乳'] });
    expect(sources('なし', '乳')).toMatchObject({ kind: 'danger', rows: ['予約で答えた：なし', 'お店で直した：乳'] });
  });
  it('書き方だけの違いと、変えていない予約は分けない', () => {
    expect(sources('海老', 'えび')).toMatchObject({ edited: false, rows: ['予約で答えた：えび'] });
    expect(sources(undefined, '卵、乳')).toMatchObject({ edited: false, rows: ['予約で答えた：卵・乳'] });
    expect(sources(null, null)).toMatchObject({ kind: 'unset', edited: false, rows: [] });
  });
});
