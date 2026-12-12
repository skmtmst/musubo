import {describe,expect,it} from 'vitest';
import {renderBroadcastMessageContent} from './render-message.js';
const context={reservationVars:{course_name:'見本 "相談"\n$& {{var.secret}}'}};
describe('予約の新しい記法は表示用の文字にだけ使う',()=>{
  it('表示用の文字をJSONとして安全に展開し、値を再解釈しない',()=>{
    const result=renderBroadcastMessageContent('flex',JSON.stringify({type:'bubble',body:{type:'text',text:'{{reservation.course_name}}'}}),context);
    expect(JSON.parse(result).body.text).toBe(context.reservationVars.course_name);
  });
  it.each(['data','uri','type'])('構造やURLの%sへは展開しない',property=>{
    expect(()=>renderBroadcastMessageContent('flex',JSON.stringify({[property]:'{{reservation.course_name}}'}),context)).toThrow('reservation_interpolation_property_not_supported');
  });
});
