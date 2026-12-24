import { fixedFieldForBlock, normalizeAllergen, RESTAURANT_RESERVATION_OTHER_MAX, type FormInputBlock, type RestaurantReservationAllergy } from '@line-crm/shared';

/** 本人の保存回答と、その公開版が指定した基本欄だけを使う。複数欄で異なる回答なら推測しない。 */
export function restaurantFormBookingContact(inputs:FormInputBlock[],answers:Record<string,unknown>) {
  const contact:{customerName?:string;customerPhone?:string}={};
  for(const [field,target] of [['name','customerName'],['tel','customerPhone']] as const) {
    const values=new Set<string>();
    for(const block of inputs.filter(block=>fixedFieldForBlock(block)===field)) {
      const value=answers[block.name];
      if(value===undefined||value===null||value==='')continue;
      if(typeof value!=='string')return null;
      if(value.trim())values.add(value.trim());
    }
    if(values.size>1)return null;
    if(values.size===1)contact[target]=[...values][0];
  }
  return contact;
}

/** 予約に使えない理由が「同じ基本欄どうしの食い違い」なら、その欄（お名前・電話番号）を返す。 */
export function restaurantFormBookingContactMismatch(inputs:FormInputBlock[],answers:Record<string,unknown>):'customerName'|'customerPhone'|null {
  for(const [field,target] of [['name','customerName'],['tel','customerPhone']] as const) {
    if(restaurantFormBookingContact(inputs.filter(block=>fixedFieldForBlock(block)===field),answers)===null)return target;
  }
  return null;
}

/**
 * フォームのアレルギーの答え（友だち情報のアレルギー欄）を、予約の allergies の形にする。
 * お店の候補にある物は候補、無い物は「そのほか」で残し、黙って落とさない。書いた文字は区切らない（表記ゆれの既存の正規化だけ）。
 * 欄が複数あれば全部を合わせる（食べ物の安全のため、食い違っても片方を捨てない）。何か答えがあれば「なし」より先に残す。
 * 答えが無い（欄が無い・未回答）時は空。1つが100文字を超える時は null（推測して切らない）。
 */
export function restaurantFormBookingAllergies(inputs:FormInputBlock[],answers:Record<string,unknown>,options:readonly string[]):RestaurantReservationAllergy[]|null {
  const list:RestaurantReservationAllergy[]=[];
  const seen=new Set<string>();
  for(const block of inputs.filter(block=>fixedFieldForBlock(block)==='allergy')) {
    const otherLabel=block.choices?.find(choice=>choice.isOther)?.label;
    const raw=answers[block.name];
    const values=Array.isArray(raw)?raw:typeof raw==='string'?[raw]:[];
    for(const value of values) {
      if(typeof value!=='string')continue;
      const clean=value.trim();
      // 「そのほか」を選んだだけで書いていない時は答えに数えない（フォームの側で止めているが、古い答えのため）。
      if(!clean||clean===otherLabel)continue;
      const normalized=normalizeAllergen(clean,options);
      // 「その他：」だけなど、表記をそろえると空になる答えは数えない。
      if(!normalized)continue;
      // 長さはお客さまの予約と同じ数え方（表記をそろえた後の文字）で見る。
      if([...normalizeAllergen(clean)].length>RESTAURANT_RESERVATION_OTHER_MAX)return null;
      const item:RestaurantReservationAllergy=normalized==='なし'||options.includes(normalized)?{kind:'option',value:normalized}:{kind:'other',value:clean};
      const key=normalizeAllergen(item.value,options);
      if(seen.has(key))continue;
      seen.add(key);
      list.push(item);
    }
  }
  const present=list.filter(item=>normalizeAllergen(item.value)!=='なし');
  return present.length?present:list;
}
