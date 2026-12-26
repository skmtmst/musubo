import { describe, expect, it } from 'vitest';
import { validateAnswer, type FormInputBlock } from '@line-crm/shared';
import { restaurantFormBookingAllergies, restaurantFormBookingContact } from './restaurant-form-booking-contact.js';

const block=(name:string,extra:Partial<FormInputBlock>={}):FormInputBlock=>({id:name,kind:'input',type:'text',name,label:name,...extra});

it('項目名や見出しを推測せず、公開版が名前・電話に指定した回答だけを使う',()=>{
  const fields=[block('real',{destinations:{realName:true}}),block('phone',{limit:{format:'tel'}}),block('customerName')];
  expect(restaurantFormBookingContact(fields,{real:' 本人 ',phone:'090-0000-0001',customerName:'別の回答'})).toEqual({customerName:'本人',customerPhone:'090-0000-0001'});
  expect(restaurantFormBookingContact([block('customerName')],{customerName:'指定していない回答'})).toEqual({});
});
it('同じ基本欄に異なる値が複数あるときは選ばず、同じ回答なら受け取る',()=>{
  const fields=[block('first',{fixedField:'name'}),block('second',{fixedField:'name'})];
  expect(restaurantFormBookingContact(fields,{first:'本人',second:'別人'})).toBeNull();
  expect(restaurantFormBookingContact(fields,{first:'本人',second:' 本人 '})).toEqual({customerName:'本人'});
});
it('文字列以外を連絡先へ変換せず、未回答の欄を勝手に埋めない',()=>{
  const fields=[block('name',{fixedField:'name'}),block('tel',{fixedField:'tel'})];
  expect(restaurantFormBookingContact(fields,{name:{value:'別人'}})).toBeNull();
  expect(restaurantFormBookingContact(fields,{name:null,tel:'  '})).toEqual({});
});

describe('フォームのアレルギーの答えを予約の形にする',()=>{
  const allergy=(name:string,extra:Partial<FormInputBlock>={}):FormInputBlock=>block(name,{type:'checkbox',fixedField:'allergy',choices:[{id:'a',label:'卵'},{id:'b',label:'えび'},{id:'o',label:'そのほか（自由に書く）',isOther:true}],...extra});
  const options=['卵','えび','乳'];
  it('候補は候補、候補に無い物は「そのほか」で残す。表記ゆれは既存の正規化だけ',()=>{
    expect(restaurantFormBookingAllergies([allergy('al')],{al:['卵','キウイ','海老']},options)).toEqual([{kind:'option',value:'卵'},{kind:'other',value:'キウイ'},{kind:'option',value:'えび'}]);
  });
  it('書いた文字を区切らない（1行の欄は1つの「そのほか」）',()=>{
    expect(restaurantFormBookingAllergies([allergy('al',{type:'text',choices:undefined})],{al:'卵と乳、少量なら可'},options)).toEqual([{kind:'other',value:'卵と乳、少量なら可'}]);
  });
  it('欄が複数あれば全部を合わせ、同じ食材は1つにする',()=>{
    expect(restaurantFormBookingAllergies([allergy('a1'),allergy('a2')],{a1:['卵'],a2:['玉子','そば']},options)).toEqual([{kind:'option',value:'卵'},{kind:'other',value:'そば'}]);
  });
  it('欄が無い・未回答・「そのほか」を選んだだけは空（「なし」にしない）',()=>{
    expect(restaurantFormBookingAllergies([block('name',{fixedField:'name'})],{name:'本人'},options)).toEqual([]);
    expect(restaurantFormBookingAllergies([allergy('al')],{al:[]},options)).toEqual([]);
    expect(restaurantFormBookingAllergies([allergy('al')],{},options)).toEqual([]);
    expect(restaurantFormBookingAllergies([allergy('al')],{al:['そのほか（自由に書く）','  ']},options)).toEqual([]);
  });
  it('「なし」と書いた答えは「なし」。ほかの答えがあればそちらを残す',()=>{
    expect(restaurantFormBookingAllergies([allergy('al',{type:'text',choices:undefined})],{al:'なし'},options)).toEqual([{kind:'option',value:'なし'}]);
    expect(restaurantFormBookingAllergies([allergy('a1',{type:'text',choices:undefined}),allergy('a2')],{a1:'なし',a2:['えび']},options)).toEqual([{kind:'option',value:'えび'}]);
  });
  it('お店の候補を読めない時は、なし以外を「そのほか」で残す',()=>{
    expect(restaurantFormBookingAllergies([allergy('al')],{al:['卵']},[])).toEqual([{kind:'other',value:'卵'}]);
  });
  it('100文字を超える答えは切らずに null（推測しない）',()=>{
    expect(restaurantFormBookingAllergies([allergy('al',{type:'text',choices:undefined})],{al:'あ'.repeat(101)},options)).toBeNull();
  });
  it('長さと空はお客さまの予約と同じ数え方（表記をそろえた後の文字）で見る',()=>{
    const text=allergy('al',{type:'text',choices:undefined});
    expect(restaurantFormBookingAllergies([text],{al:'その他：'},options)).toEqual([]);
    expect(restaurantFormBookingAllergies([text],{al:'㍿'.repeat(25)},options)).toEqual([{kind:'other',value:'㍿'.repeat(25)}]);
    expect(restaurantFormBookingAllergies([text],{al:'㍿'.repeat(26)},options)).toBeNull();
    expect(restaurantFormBookingAllergies([text],{al:'😀'.repeat(100)},options)).toHaveLength(1);
  });
});

describe('アレルギーの文字数：フォームの検証と予約への変換が同じ結果',()=>{
  const a=(n:number)=>'あ'.repeat(n);
  const text=block('al',{type:'text',fixedField:'allergy'});
  const CASES:[string,string,boolean][]=[
    ['ちょうど100',a(100),true],['101',a(101),false],['「その他：」＋100',`その他：${a(100)}`,true],['98文字＋「…」',`${a(98)}…`,false],
    ['97文字＋「㈱」',`${a(97)}㈱`,true],['99文字＋「℃」',`${a(99)}℃`,false],['絵文字（あ＋99）',`あ${'😀'.repeat(99)}`,true],['「ｶﾞ」×100','ｶﾞ'.repeat(100),true],['「ｶﾞ」×101','ｶﾞ'.repeat(101),false],
  ];
  it.each(CASES)('%s',(_name,value,ok)=>{
    expect(validateAnswer(text,value)===null).toBe(ok);
    expect(restaurantFormBookingAllergies([text],{al:value},[])!==null).toBe(ok);
  });
});
