import { formatYen } from '@line-crm/shared';
import { useId } from 'react';
import type { RestaurantCustomerCourse } from '@line-crm/shared';
import Card from './ui/card.js';
import { ChoiceInput, FormChoiceRow, FieldLabel } from './forms/controls.js';

export default function CourseChoice({courses,value,onChange,disabled=false}:{courses:RestaurantCustomerCourse[];value:string|null;onChange:(id:string|null)=>void;disabled?:boolean}) {
 const groupId=useId();
 const choices=<div role="radiogroup" aria-labelledby={groupId}>
   <FormChoiceRow selected={!value}><ChoiceInput type="radio" name={groupId} checked={!value} disabled={disabled} onChange={()=>onChange(null)} />席のみ（120分）</FormChoiceRow>
   {courses.map(c=><FormChoiceRow key={c.id} selected={value===c.id}><ChoiceInput type="radio" name={groupId} checked={value===c.id} disabled={disabled} onChange={()=>onChange(c.id)} /><span className="min-w-0 truncate" title={`${c.name}・${formatYen(c.price).replace(/^¥/, '')}円・${c.durationMinutes}分`}>{c.name}・{formatYen(c.price).replace(/^¥/, '')}円・{c.durationMinutes}分</span></FormChoiceRow>)}
  </div>;
 return <Card className="p-4 mb-4 space-y-2">
  <FieldLabel id={groupId}>コース</FieldLabel>
  {choices}
 </Card>;
}
