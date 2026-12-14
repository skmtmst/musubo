import {describe,expect,it} from 'vitest';
import {countInterpolationTemplateCharacters,maskInterpolationTokensForValidation} from './interpolation-template-length.js';
describe('入力中の参照コードを札一つとして数える',()=>{
  it.each(['{{name}}','{{ field.pet_name }}','{{var.store_phone}}','{{date+30:ymd}}','{{days_until:2027-01-01}}','{{answer:long-form-id:stable-block-id}}','{{reservation.reservation_datetime}}'])('対応する参照だけを1文字にする: %s',token=>{
    expect(countInterpolationTemplateCharacters(`見本🌿${token}`)).toBe(4);
    expect(maskInterpolationTokensForValidation(token)).toBe('x');
  });
  it('未知のコードを短く見せて保存上限をすり抜けさせない',()=>{
    const text='{{not_a_supported_token}}';
    expect(countInterpolationTemplateCharacters(text)).toBe([...text].length);
  });
  it('不正なIDの回答参照を札として扱わない',()=>{
    const text='{{answer:form:block.with.dot}}';
    expect(maskInterpolationTokensForValidation(text)).toBe(text);
  });
  it('普通の文字は絵文字と改行も一文字ずつ数える',()=>{
    expect(countInterpolationTemplateCharacters('あ🌿\nい')).toBe(4);
  });
});
