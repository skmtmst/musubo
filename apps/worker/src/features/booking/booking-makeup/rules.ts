import {GapError} from '../../../services/gap-common.js';
export interface MakeupRule {enabled:boolean;cutoffHours:number;validDays:number;monthlyCap:number;target:'same_kind'|'list';targetIds:string[];expiryMode?:'days'|'end_of_next_month';expiryNoticeEnabled?:boolean}
export function makeupRule(value:unknown):MakeupRule {
 const r=value as MakeupRule;
 if(!r||typeof r.enabled!=='boolean'||!Number.isInteger(r.cutoffHours)||r.cutoffHours<0||r.cutoffHours>168
  ||!Number.isInteger(r.validDays)||r.validDays<1||r.validDays>366||!Number.isInteger(r.monthlyCap)||r.monthlyCap<1||r.monthlyCap>52
  ||!['same_kind','list'].includes(r.target)||!Array.isArray(r.targetIds)||r.targetIds.length>100||r.targetIds.some(x=>typeof x!=='string')||(r.target==='list'&&!r.targetIds.length)
  ||(r.expiryMode!==undefined&&!['days','end_of_next_month'].includes(r.expiryMode))||(r.expiryNoticeEnabled!==undefined&&typeof r.expiryNoticeEnabled!=='boolean'))throw new GapError('invalid_makeup_rule');
 return r;
}
export function makeupExpiry(startsAt:string,rule:MakeupRule):string {
 const start=Date.parse(startsAt);if(!Number.isFinite(start))throw new GapError('invalid_makeup_start');
 if(rule.expiryMode!=='end_of_next_month')return new Date(start+rule.validDays*86_400_000).toISOString();
 const local=new Date(start+9*3_600_000);
 return new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth()+2,1)-9*3_600_000-1).toISOString();
}
