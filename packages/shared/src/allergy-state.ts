/** 登録情報の照合用。料理の安全性や自由文の意味を推測しない。 */
const aliases: Record<string,string> = {
 'たまご':'卵','玉子':'卵','卵':'卵','乳':'乳','牛乳':'乳','みるく':'乳',
 '小麦':'小麦','こむぎ':'小麦','蕎麦':'そば','そば':'そば','落花生':'落花生','ぴーなっつ':'落花生',
 'えび':'えび','海老':'えび','蝦':'えび','かに':'かに','蟹':'かに','くるみ':'くるみ','胡桃':'くるみ',
};
/**
 * 「なし」とみなす言い方。表記をそろえた後（全角・半角をそろえ、空白と終わりの句点を外す）に完全に一致した時だけ「なし」にする。
 * 「卵なし」「えび以外なし」のような文は一致しないので「なし」にせず、そのままアレルギーありとして注意を出す。
 * カタカナの「ナシ」は果物の梨と区別できないので入れない（アレルギーありの側に倒す）。
 */
export const ALLERGY_NONE_WORDS:readonly string[]=['なし','無し','ない','無い','なしです','無しです','ないです','特になし','特に無し','特にない','特に無い','特にありません','ありません','アレルギーなし','アレルギー無し','アレルギーはありません','アレルギーはないです','none','no','nothing','n/a'];
function noneKey(value:string){return value.normalize('NFKC').replace(/[\s\u3000]/g,'').replace(/[。．.!！]+$/,'').toLowerCase();}
const noneKeys=new Set(ALLERGY_NONE_WORDS.map(noneKey));
/** 決めた言い方に完全に一致した時だけ真。迷う文は偽（アレルギーありの側に倒す）。 */
export function isAllergyNoneWord(value:string):boolean{return noneKeys.has(noneKey(text(value)));}
function text(value:string){return value.normalize('NFKC').trim().replace(/^その他\s*:\s*/, '').replace(/^その他\s*：\s*/, '');}
/** アレルギーの文字の上限。そのほかの答え・友だち情報・お店の候補で同じ。 */
export const ALLERGY_TEXT_MAX=100;
/**
 * アレルギーの文字数の数え方（全部の口で同じ）。全角・半角をそろえ（NFKC）、前後の空白と「その他：」を外した本文を1文字ずつ数える。
 * 「…」は「...」の3文字、「ｶﾞ」は「ガ」の1文字、絵文字は1文字。画面の残り文字数もこれで数える。
 */
export function allergyTextLength(value:string):number{return [...text(value)].length;}
function kana(value:string){return value.replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60));}
export function normalizeAllergen(value:string, options:readonly string[]=[]):string {
 const clean=text(value), normalized=noneKeys.has(noneKey(clean))?'なし':aliases[kana(clean)]??clean;
 if (normalized === 'なし') return 'なし';
 const existing=options.find(option=>normalizeAllergen(option)!=='なし' && kana(normalizeAllergen(option)).toLowerCase()===kana(normalized).toLowerCase());
 return existing === undefined ? normalized : normalizeAllergen(existing);
}
/**
 * 1つの答えの見分け。先に「なし（アレルギーなし）か品目か」を分け、品目だけが整えた後の文字の鍵を持つ。
 * 「なし」は品目と別の種類なので、梨の「ナシ」（カナをひらがなにすると「なし」）とは決して同じにならない。空は null。
 */
export type AllergenIdentity={kind:'none'}|{kind:'item';key:string};
export function allergenIdentity(value:string):AllergenIdentity|null{
 const normalized=normalizeAllergen(value);
 if(!normalized)return null;
 return normalized==='なし'?{kind:'none'}:{kind:'item',key:kana(normalized).toLowerCase()};
}
/** 同じ答えか。種類を先に比べ、品目どうしの時だけ整えた後の文字を比べる（似ているだけの物は別）。 */
export function sameAllergen(a:string,b:string):boolean{
 const x=allergenIdentity(a),y=allergenIdentity(b);
 if(!x||!y||x.kind!==y.kind)return false;
 return x.kind==='none'||(y.kind==='item'&&x.key===y.key);
}
/** 品目どうしの照合用の鍵（classify・照合の中だけで使う。「なし」はここへ来る前に外す）。 */
function key(value:string){const id=allergenIdentity(value);return id?.kind==='item'?id.key:'';}
function valuesOf(raw:unknown):string[]{
 if(typeof raw==='string'){try{const parsed:unknown=JSON.parse(raw);if(Array.isArray(parsed))return valuesOf(parsed);}catch{/* 旧自由記述をそのまま注意として扱う */}return raw.trim()?[raw]:[];}
 return Array.isArray(raw)?raw.flatMap(v=>typeof v==='string'?[v]:v&&typeof v==='object'&&'value'in v&&typeof v.value==='string'?[v.value]:[]):[];
}
export type AllergyState={state:'unset'|'none'|'present';values:string[]};
export function classifyAllergy(raw:unknown):AllergyState {
 const values=valuesOf(raw).map(value=>normalizeAllergen(value)).filter(Boolean);
 const actual=[...new Map(values.filter(v=>v!=='なし').map(v=>[key(v),v])).values()];
 return actual.length?{state:'present',values:actual}:{state:values.length?'none':'unset',values:[]};
}
/** 空の一致結果は「安全」の意味ではなく、登録された単語同士の照合結果。 */
export function allergenOverlap(customer:unknown,course:unknown):string[]{
 const ingredients=new Set(classifyAllergy(course).values.map(key));
 return classifyAllergy(customer).values.filter(v=>ingredients.has(key(v)));
}
export function canonicalAllergyOptions(values:readonly string[]):string[]{
 const options = new Map<string,string>();
 for (const value of values.map(value=>normalizeAllergen(value))) if(value && value !== 'なし' && !options.has(key(value))) options.set(key(value),value);
 return [...options.values()];
}
