import type { VisitStampSettings } from '@line-crm/shared';

export function stampExpiry(at:string,months:number|null,jst=false):string|null {
  if(months===null)return null;const offset=jst?9*3600000:0,d=new Date(Date.parse(at)+offset),day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+months);
  const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(Math.min(day,last));return new Date(d.getTime()-offset).toISOString();
}
/** 最初の押印をSQL内で選び、同時の初回押印でも起点を一つにする。受け取りは来店に数えない。 */
export function stampExpiryExpression(s:VisitStampSettings,at:string):{sql:string;args:unknown[]} {
  if(s.expiryBasis==='none'||s.expiryMonths===null)return {sql:'NULL',args:[]};
  if(s.expiryBasis!=='first_visit')return {sql:'?',args:[stampExpiry(at,s.expiryMonths,s.expiryBasis==='last_visit')]};
  return {sql:`(SELECT strftime('%Y-%m-%dT%H:%M:%fZ',strftime('%Y-%m-%d',date(anchor,'start of month',?,
    '+'||(MIN(CAST(strftime('%d',anchor) AS INTEGER),CAST(strftime('%d',date(anchor,'start of month',?,'-1 day')) AS INTEGER))-1)||' days'))
    ||strftime('T%H:%M:%f',anchor),'-9 hours') FROM (SELECT strftime('%Y-%m-%dT%H:%M:%f',COALESCE((SELECT e.occurred_at FROM visit_stamp_entries e
    WHERE e.card_id=w.card_id AND e.friend_id=w.friend_id AND e.kind IN ('visit','manual','paper') AND e.delta>0
    AND e.idempotency_key<>'@receipt-bonus' ORDER BY julianday(e.occurred_at),e.rowid LIMIT 1),?),'+9 hours') AS anchor))`,
    args:[`+${s.expiryMonths} months`,`+${s.expiryMonths+1} months`,at]};
}
