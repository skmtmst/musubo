import { yenPercent } from '@line-crm/shared';
import { validCancellationPolicy, cancellationQuote, type CancellationPolicy } from '../booking/booking-cancellation.js';
import { GapError } from '../../services/gap-common.js';
export interface RestaurantPaymentPolicy {
 kind:'full'|'amount'|'percent';value:number;
 conditions:{minPeople:number|null;weekdays:number[]|null;timeBand:string|null};
 cancellation:CancellationPolicy;
}
export function paymentPolicy(value:unknown):RestaurantPaymentPolicy {
 if(!value||typeof value!=='object')throw new GapError('invalid_payment_policy');
 const p=value as RestaurantPaymentPolicy,c=p.conditions;
 if(!['full','amount','percent'].includes(p.kind)||!Number.isSafeInteger(p.value)||p.value<1||p.value>(p.kind==='amount'?99999999:100)
 ||p.kind==='full'&&p.value!==100||!validCancellationPolicy(p.cancellation)||!p.cancellation.enabled||!c
 ||c.minPeople!==null&&(!Number.isInteger(c.minPeople)||c.minPeople<1||c.minPeople>100)
 ||c.weekdays!==null&&(!Array.isArray(c.weekdays)||c.weekdays.length<1||c.weekdays.some(d=>!Number.isInteger(d)||d<0||d>6))
 ||c.timeBand!==null&&(!/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(c.timeBand)||c.timeBand.slice(0,5)>=c.timeBand.slice(6)))throw new GapError('invalid_payment_policy');
 // First version: every non-free tier must cover the entire deposit. No partial refund or top-up.
 const positive=p.cancellation.tiers.filter(t=>t.percent>0).map(t=>t.percent);
 if(!positive.length||p.cancellation.noShowPercent===0||p.kind!=='amount'&&Math.min(...positive,p.cancellation.noShowPercent)<(p.kind==='full'?100:p.value))throw new GapError('partial_refund_not_approved',409);
 return p;
}
export function paymentAmounts(policy:RestaurantPaymentPolicy,total:number,starts:string,people:number,timezone:string){
 if(!Number.isSafeInteger(total)||total<50||total>99999999)throw new GapError('invalid_payment_amount');
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:timezone,weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(starts));
 const get=(name:string)=>parts.find(p=>p.type===name)?.value??'';
 const day=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(get('weekday')),time=get('hour')+':'+get('minute'),c=policy.conditions;
 const applies=(c.minPeople===null||people>=c.minPeople)&&(c.weekdays===null||c.weekdays.includes(day))&&(c.timeBand===null||time>=c.timeBand.slice(0,5)&&time<c.timeBand.slice(6));
 if(!applies)throw new GapError('deposit_not_applicable',409);
 const deposit=policy.kind==='amount'?Math.min(total,policy.value):yenPercent(total,policy.kind==='full'?100:policy.value);
 if(deposit<50)throw new GapError('invalid_payment_amount');
 if(policy.cancellation.tiers.some(t=>t.percent>0&&yenPercent(total,t.percent)<deposit)||yenPercent(total,policy.cancellation.noShowPercent)<deposit)throw new GapError('partial_refund_not_approved',409);
 return {amountTotal:total,depositAmount:deposit,balanceDue:total-deposit,currency:'JPY' as const,refund:cancellationQuote(policy.cancellation,starts,total),testMode:true,simulation:false};
}
