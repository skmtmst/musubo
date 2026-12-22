import { fixedFieldForBlock, type FormInputBlock } from '@line-crm/shared';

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
