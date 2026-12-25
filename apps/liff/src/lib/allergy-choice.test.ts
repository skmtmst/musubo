import { describe, expect, it } from 'vitest';
import { allergyDraftItems, allergyDraftText, allergyInputProblem, allergyPayload, allergyRejected, allergyRows, EMPTY_ALLERGY_DRAFT, toggleAllergyChoice, type AllergyDraft } from './allergy-choice';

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
    expect(allergyDraftItems(draft({ picked: ['なし'] }))).toEqual(['アレルギーなし']);
    expect(allergyDraftText(draft({ picked: ['なし'] }))).toBe('アレルギーなし');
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
    expect(allergyPayload(draft({ otherOn: true, otherText: 'なし' }), OPTIONS)).toEqual({ ok: false, problem: 'アレルギーがない場合は「アレルギーなし」を選んでください' });
    for (const text of ['無し', '特になし', 'アレルギーはありません。']) expect(allergyPayload(draft({ otherOn: true, otherText: text }), OPTIONS)).toEqual({ ok: false, problem: 'アレルギーがない場合は「アレルギーなし」を選んでください' });
    // 文の中の「なし」は品目として送る
    expect(allergyPayload(draft({ otherOn: true, otherText: '卵なし' }), OPTIONS)).toEqual({ ok: true, allergies: [{ kind: 'other', value: '卵なし' }] });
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
  it('候補の変更（allergy_option_unavailable）の時だけ真。ほかの理由・ほかの状態では偽', () => {
    expect(allergyRejected({ status: 400, code: 'allergy_option_unavailable', body: { error: 'allergy_option_unavailable', fields: { allergies: ['x'] } } })).toBe(true);
    expect(allergyRejected({ status: 400, body: { error: 'allergy_option_unavailable' } })).toBe(true);
    expect(allergyRejected({ status: 400, body: { code: 'allergy_option_unavailable' } })).toBe(true);
    // 欄が allergies でも、理由が書き方・「なし」の矛盾・形の誤りなら「候補が変わった」とは案内しない
    expect(allergyRejected({ status: 400, code: 'invalid_allergy_text', body: { fields: { allergies: ['x'] } } })).toBe(false);
    expect(allergyRejected({ status: 400, code: 'allergy_none_with_others', body: { fields: { allergies: ['x'] } } })).toBe(false);
    expect(allergyRejected({ status: 400, body: { error: 'invalid_customer_details', fields: { allergies: ['invalid'] } } })).toBe(false);
    expect(allergyRejected({ status: 409, code: 'allergy_option_unavailable', body: {} })).toBe(false);
    expect(allergyRejected(new Error('network'))).toBe(false);
    expect(allergyRejected(null)).toBe(false);
  });
});

describe('書き方・「なし」の矛盾で断られた時の理由', () => {
  it('invalid_allergy_text と allergy_none_with_others はお店の言葉を欄の下へ。ほかは null', () => {
    expect(allergyInputProblem({ status: 400, code: 'invalid_allergy_text', body: { message: 'そのほかのアレルギーは100文字以内で書いてください' } })).toBe('そのほかのアレルギーは100文字以内で書いてください');
    expect(allergyInputProblem({ status: 400, body: { error: 'allergy_none_with_others', message: '「アレルギーなし」とほかのアレルギーは一緒に選べません' } })).toBe('「アレルギーなし」とほかのアレルギーは一緒に選べません');
    expect(allergyInputProblem({ status: 400, code: 'invalid_allergy_text', body: {} })).toBe('アレルギーの内容を確かめてください');
    expect(allergyInputProblem({ status: 400, code: 'invalid_allergy_text', body: { message: 'あ'.repeat(121) } })).toBe('アレルギーの内容を確かめてください');
    expect(allergyInputProblem({ status: 400, code: 'allergy_option_unavailable', body: { message: 'x' } })).toBeNull();
    expect(allergyInputProblem({ status: 409, code: 'invalid_allergy_text', body: { message: 'x' } })).toBeNull();
    expect(allergyInputProblem(null)).toBeNull();
  });
});

describe('そのほかの長さはサーバーと同じ数え方', () => {
  it('整えた後の文字で数える（㍿は「株式会社」4文字、絵文字は1文字、文字の無い物は読み取れない）', () => {
    const items = (value: string) => draft({ otherOn: true, otherText: value });
    expect(allergyPayload(items('㍿'.repeat(25)), [])).toMatchObject({ ok: true });
    expect(allergyPayload(items('㍿'.repeat(26)), [])).toEqual({ ok: false, problem: 'そのほかのアレルギーは100文字以内で書いてください' });
    expect(allergyPayload(items('卵' + '😀'.repeat(99)), [])).toMatchObject({ ok: true });
    expect(allergyPayload(items('😀😀'), [])).toEqual({ ok: false, problem: 'そのほかのアレルギーは文字で書いてください' });
    expect(allergyPayload(items('その他：'), [])).toMatchObject({ ok: false });
  });
});
