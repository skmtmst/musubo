import { expect, it } from 'vitest';
import type { FormInputBlock } from '@line-crm/shared';
import { restaurantFormBookingContact } from './restaurant-form-booking-contact.js';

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
