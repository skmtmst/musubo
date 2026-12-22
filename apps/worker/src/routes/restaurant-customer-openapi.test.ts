import { it, expect } from 'vitest';
import { app } from '../index.js';
it('公開仕様も席予約の任意欄・席種・休業理由・遅刻案内を説明する',async()=>{
  const spec=await (await app.request('/openapi.json')).json() as any;
  const input=(path:string,method:string)=>spec.paths[path][method].requestBody.content['application/json'].schema.properties;
  for(const path of ['/api/liff/restaurant/holds','/api/liff/restaurant/reservations/{id}/confirm']) {
    const properties=input(path,'post');
    expect(properties.note).toMatchObject({maxLength:200});
    expect(properties.customerPhone).toMatchObject({maxLength:50});
  }
  const output=(path:string,method='get')=>spec.paths[path][method].responses['200'].content['application/json'].schema.properties.data;
  const availability=output('/api/liff/restaurant/availability').properties;
  expect(availability.unavailableReason.enum).toEqual(['temporary_closed','private_event','regular_closed','full','cutoff','party_too_large']);
  expect(availability.slots.items.properties).toHaveProperty('seatTypes');
  expect(availability.lateArrivalPolicy.properties).toHaveProperty('cancelAfterMinutes');
  expect(spec.components.schemas.RestaurantCustomerBooking.properties).toHaveProperty('seatType');
  expect(input('/api/restaurant-test/opening-hours','put')).toHaveProperty('lateArrivalPolicy');
  expect(output('/api/restaurant-test/opening-hours').properties).toHaveProperty('lateArrivalPolicy');
  expect(output('/api/restaurant-test/reservation-link','post').properties.url.description).toContain('https://liff.line.me/<店舗のLIFF ID>?page=restaurant&token=<token>');
});
it('営業時間の公開契約は確認不能と休業を分けた6状態を必須にする', async () => {
  const spec = await (await app.request('/openapi.json')).json() as any;
  const schema = spec.paths['/api/restaurant-test/opening-hours'].get.responses['200'].content['application/json'].schema.properties.data;
  expect(schema.required).toContain('hoursStatus');
  expect(schema.properties.hoursStatus.enum).toEqual(['available', 'closed', 'temporarily_closed', 'permanently_closed', 'unavailable', 'unconfigured']);
});
it('週の空きは本人認証と重複なし1〜8日を要求し、日ごとの確認不能も説明する',async()=>{
  const spec=await(await app.request('/openapi.json')).json() as any;
  const week=spec.paths['/api/liff/restaurant/availability/week'].get;
  const single=spec.paths['/api/liff/restaurant/availability'].get;
  for(const name of ['liffId','Authorization','storeId','guestCount'])expect(week.parameters.find((p:any)=>p.name===name)).toEqual(single.parameters.find((p:any)=>p.name===name));
  expect(week.parameters.find((p:any)=>p.name==='dates')).toMatchObject({in:'query',required:true,style:'form',explode:false,schema:{type:'array',minItems:1,maxItems:8,uniqueItems:true,items:{type:'string',format:'date'}}});
  expect(week.parameters.find((p:any)=>p.name==='courseId')).toMatchObject({required:false});
  const days=week.responses['200'].content['application/json'].schema.properties.data;
  expect(days).toMatchObject({type:'array',minItems:1,maxItems:8});
  expect(week.responses['429'].headers).toHaveProperty('Retry-After');
  expect(days.items.oneOf).toEqual(expect.arrayContaining([
    single.responses['200'].content['application/json'].schema.properties.data,
    {type:'null'},
    {type:'object',required:['error'],properties:{error:{const:'unavailable'}}},
  ]));
});
