export interface DepositRule {
 kind:'none'|'amount'|'percent';value:number|null;
 conditions:{always:boolean;minPeople:number|null;weekdays:number[]|null;timeBand:string|null};version:number;
}
export interface CancellationOptions {cardRequiredFor:'all'|'no_show_flagged'|'conditions';chargeMode:'manual'|'auto';version:number;autoChargeAvailable:false}
export interface BookingGroupView {groupId:string;ownerName:string|null;version:number;members:Array<{bookingId:string;personName:string;label:string;menuName:string;staffName:string|null;startsAt:string;endsAt:string;status:string;version?:number}>}

/** 金・土の夜。閉店は既存の予約枠で制限し、日付またぎの前営業日への帰属は行わない。 */
export const FRIDAY_SATURDAY_DEPOSIT_TIME_BAND = '17:00-24:00';
/** 24:00 は区間の終端だけに使える。開始時刻は通常の00〜23時。 */
export function isDepositTimeBand(value: unknown): value is string {
 return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d-(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(value) && value.slice(0, 5) < value.slice(6);
}
export function isFridaySaturdayDepositNight(conditions: DepositRule['conditions']): boolean {
 return !conditions.always && conditions.timeBand === FRIDAY_SATURDAY_DEPOSIT_TIME_BAND
  && conditions.weekdays?.length === 2 && conditions.weekdays.includes(5) && conditions.weekdays.includes(6);
}
