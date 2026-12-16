import { afterEach, beforeEach, expect, it } from 'vitest';
import { saveVersionedAccountSetting } from '@line-crm/db';
import { DEFAULT_ALLERGY_OPTIONS } from '@line-crm/shared';
import { createStyleScheduleFixture } from '../test-utils/style-schedule-fixture.js';
import { validateReservationAllergies } from './restaurant-reservation-allergies.js';
let fixture: ReturnType<typeof createStyleScheduleFixture>;
beforeEach(()=>{fixture=createStyleScheduleFixture()});
afterEach(()=>fixture.raw.close());
it('LINE未連携の店舗は共通の標準候補を保存できる',async()=>{
 for(const value of DEFAULT_ALLERGY_OPTIONS) {
  const result=await validateReservationAllergies(fixture.db,'other-store',[{kind:'option',value}]);
  expect(result).toMatchObject({ok:true,values:[{kind:'option',value}]});
 }
});
it('LINE未連携でも標準外の候補名は候補として受け付けない',async()=>{
 expect(await validateReservationAllergies(fixture.db,'other-store',[{kind:'option',value:'未登録の食材'}])).toMatchObject({ok:false});
});
it('LINE未連携でも自由記述と保存済みの候補は保持できる',async()=>{
 const values=[{kind:'option',value:'店舗独自の食材'},{kind:'other',value:'少量も不可'}];
 expect(await validateReservationAllergies(fixture.db,'other-store',values,['店舗独自の食材'])).toMatchObject({ok:true,values});
});
it('LINE連携店舗は店舗ごとの設定を使う',async()=>{
 await saveVersionedAccountSetting(fixture.db,{accountId:'a',key:'friend.allergy_options_v1',data:['店舗独自の食材'],expectedVersion:0});
 expect(await validateReservationAllergies(fixture.db,'store',[{kind:'option',value:'店舗独自の食材'}])).toMatchObject({ok:true});
 expect(await validateReservationAllergies(fixture.db,'store',[{kind:'option',value:DEFAULT_ALLERGY_OPTIONS[0]}])).toMatchObject({ok:false});
});
