import {describe,it,expect} from 'vitest';
import {classifyAllergy,normalizeAllergen,allergenOverlap,canonicalAllergyOptions,allergenIdentity,sameAllergen,isAllergyNoneWord} from './allergy-state.js';
describe('アレルギーの共通判定',()=>{
 it.each([null,undefined,'',' ',[],'[]'])('未設定を明示なしにしない: %j',raw=>expect(classifyAllergy(raw).state).toBe('unset'));
 it.each(['なし','無し','その他：なし',' その他: 無し ',[{kind:'other',value:'なし'}],'["無し"]'])('明示なし: %j',raw=>expect(classifyAllergy(raw)).toEqual({state:'none',values:[]}));
 it('実際の注意があればなしより優先し、壊れた旧値も捨てない',()=>{expect(classifyAllergy(['なし','卵'])).toEqual({state:'present',values:['卵']});expect(classifyAllergy('["えび"').state).toBe('present')});
 it('主要品目だけ漢字の同義語を持ち、自由文は安全と推測しない',()=>{expect(normalizeAllergen('きうい',['キウイ'])).toBe('キウイ');expect(normalizeAllergen('海老')).toBe('えび');expect(normalizeAllergen(' 蟹 ')).toBe('かに');expect(normalizeAllergen('えびは食べられます')).toBe('えびは食べられます')});
 it('かな・幅・主要漢字をそろえ重なりを返す（空は安全判定ではない）',()=>{expect(allergenOverlap([{kind:'other',value:'ｴﾋﾞ'}, {kind:'option',value:'卵'}],['海老','タマゴ','小麦'])).toEqual(['えび','卵']);expect(allergenOverlap('その他：エビ',['えび'])).toEqual(['えび']);expect(allergenOverlap(null,['えび'])).toEqual([]);expect(allergenOverlap('なし',['えび'])).toEqual([])});
 it('共通候補は名寄せし、なしを食材候補にしない',()=>expect(canonicalAllergyOptions(['えび','エビ','海老','なし','無し','ｷｳｲ','キウイ'])).toEqual(['えび','キウイ']));
});

it.each([['ナシ','なし'],['なし','ナシ'],['梨','無し'],['ナシ','無し']])('梨を明示なしと混ぜても失わない: %j',(...values)=>{
 expect(classifyAllergy(values).state).toBe('present');expect(classifyAllergy(values).values).toEqual([values.find(v=>v==='ナシ'||v==='梨')]);
});
it('明示なしを果物の候補へ寄せず、果物をなしへ寄せない',()=>{
 expect(normalizeAllergen('なし',['ナシ'])).toBe('なし');expect(normalizeAllergen('ナシ',['なし','無し'])).toBe('ナシ');
 expect(canonicalAllergyOptions(['ナシ','なし','無し'])).toEqual(['ナシ']);expect(allergenOverlap(['ナシ','なし'],['ナシ'])).toEqual(['ナシ']);
});
it('「なし」は決めた言い方に完全に一致した時だけ。文の中の「なし」は品目として残す',()=>{
 for(const word of ['なし','無し','ない','なしです','特になし','特に無し','特にありません','ありません','アレルギーなし','アレルギーはありません','ＮＯＮＥ','None','n/a','特に なし。','無し！'])expect([word,classifyAllergy(word).state]).toEqual([word,'none']);
 for(const sentence of ['卵なし','えび以外なし','なしではない','特になしだが卵は少し','ナシ','ﾅｼ','梨'])expect([sentence,classifyAllergy(sentence).state]).toEqual([sentence,'present']);
 expect(isAllergyNoneWord('特になし')).toBe(true);expect(isAllergyNoneWord('卵なし')).toBe(false);
});
it('同じ品目かは整えた後の文字で見る',()=>{
 expect(sameAllergen('海老','えび')).toBe(true);expect(sameAllergen('エビ','えび')).toBe(true);
 expect(sameAllergen('甲殻類','えび')).toBe(false);expect(sameAllergen('えびせん','えび')).toBe(false);
 // 先に種類を分ける：梨の「ナシ」は品目、「なし」はアレルギーなし。鍵の文字が似ていても同じにしない
 expect(allergenIdentity('なし')).toEqual({kind:'none'});expect(allergenIdentity('ナシ')).toEqual({kind:'item',key:'なし'});
 expect(sameAllergen('なし','ナシ')).toBe(false);expect(sameAllergen('無し','ﾅｼ')).toBe(false);expect(sameAllergen('ナシ','ﾅｼ')).toBe(true);
 expect(allergenIdentity('  ')).toBeNull();expect(sameAllergen('','')).toBe(false);
});
