import {it,expect} from 'vitest';
import {unresolvedInterpolationNames} from './interpolation-resolution.js';
it('実値内の札を未解決にせず、元の不正キーだけを示す',()=>{
  expect(unresolvedInterpolationNames('{{name}} {{var.hours}} {{var.INVALID}} {{field.memo}} {{field.INVALID}}',{
    displayName:'{{name}}',vars:{hours:'{{var.literal}}'},fields:{memo:'{{field.literal}}'},
  })).toEqual(['var.INVALID','field.INVALID']);
});
it('本人の値を渡していない参照と空の店舗URLは解決済みにしない',()=>{
  expect(unresolvedInterpolationNames('{{answer:sample-form:sample-block}} {{reservation.meet_url}} {{var.reservation_url}}',{
    vars:{reservation_url:''},
  })).toEqual(['answer:sample-form:sample-block','reservation.meet_url','var.reservation_url']);
});
