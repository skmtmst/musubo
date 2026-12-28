import type {VisitStampSettings} from '@line-crm/shared';
import {safeRestaurantHttpsUrl} from './restaurant-media-links.js';

export class StampError extends Error {
  readonly fields: Record<string, string>;
  constructor(message: string, public status: 400|401|403|404|409|422|429 = 400, keys: readonly string[] = [], public readonly code?:string, public readonly operationId?:string) {
    super(message);
    this.fields = Object.fromEntries(keys.map(key => [key, message]));
  }
}
export function pendingOperationError(message:string,operationId:string):StampError {
  return new StampError(message,409,[],'operation_pending',operationId);
}
export function stampId(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w:-]{1,160}$/.test(value)) throw new StampError('識別番号を確認してください');
  return value;
}
export function validateStampSettings(s: VisitStampSettings): void {
  if (!s || !['visit','amount'].includes(s.mode) || !Number.isSafeInteger(s.amountUnit) || s.amountUnit<1 || s.amountUnit>100000000
    || !Number.isSafeInteger(s.maxPerVisit) || s.maxPerVisit<1 || s.maxPerVisit>10000
    || !Number.isSafeInteger(s.firstVisitBonus) || s.firstVisitBonus<0 || s.firstVisitBonus>10000
    || (s.expiryMonths!==null && (!Number.isSafeInteger(s.expiryMonths)||s.expiryMonths<1||s.expiryMonths>120))
    || typeof s.timezone!=='string'||!s.timezone||s.timezone.length>100
    || !Array.isArray(s.multipliers)||s.multipliers.length>20 || !Array.isArray(s.rankMultipliers)||s.rankMultipliers.length>20
    || !Array.isArray(s.rewards)||!s.rewards.length||s.rewards.length>20) throw new StampError('スタンプの設定を確認してください', 400, ["settings"]);
  if((s.slotCount!==undefined&&(!Number.isSafeInteger(s.slotCount)||s.slotCount<1||s.slotCount>10000))||(s.maxStackedStamps!==undefined&&(!Number.isSafeInteger(s.maxStackedStamps)||s.maxStackedStamps<1||s.maxStackedStamps>10000))||(s.stackingOrder!==undefined&&!['bonus_then_multipliers','multipliers_then_bonus'].includes(s.stackingOrder)))throw new StampError('マスの数・重ねた上限・順序を確認してください', 400, ["settings"]);
  if (s.backgroundColor !== undefined && !/^#[0-9a-f]{6}$/i.test(s.backgroundColor)) throw new StampError('カードの色を確認してください', 400, ["settings"]);
  if (s.backgroundImageUrl != null && (!safeRestaurantHttpsUrl(s.backgroundImageUrl) || s.backgroundImageUrl.length > 2000)) throw new StampError('背景画像を確認してください', 400, ["settings"]);
  if (s.expiryBasis !== undefined && !['last_visit','first_visit','none'].includes(s.expiryBasis)) throw new StampError('期限の起点を確認してください', 400, ["settings"]);
  if (s.expiryBasis && s.expiryBasis !== 'none' && s.expiryMonths === null) throw new StampError('期限の長さを選んでください', 400, ["settings"]);
  if (s.expiryReminder !== undefined && !['none','day_before','three_days_before','week_before','two_weeks_before','month_before'].includes(s.expiryReminder)) throw new StampError('期限のお知らせを確認してください', 400, ["settings"]);
  if (s.completion !== undefined && !['repeat','next_card'].includes(s.completion)) throw new StampError('ゴール後のカードを確認してください', 400, ["settings"]);
  if (s.completion === 'next_card') stampId(s.nextCardId);
  if (s.tier !== undefined && !['normal','silver','gold'].includes(s.tier)) throw new StampError('カードの種類を確認してください', 400, ["settings"]);
  if (s.upgradeAfterGoals !== undefined && (!Number.isSafeInteger(s.upgradeAfterGoals) || s.upgradeAfterGoals < 1 || s.upgradeAfterGoals > 100)) throw new StampError('上がるまでのゴールの回数は1〜100回です', 400, ["upgradeAfterGoals"]);
  if (s.instructions !== undefined && (typeof s.instructions !== 'string' || [...s.instructions].length > 500)) throw new StampError('使い方の説明は500字までです', 400, ["settings"]);
  if (s.receiptBonus !== undefined && (!Number.isSafeInteger(s.receiptBonus) || s.receiptBonus < 0 || s.receiptBonus > 50)) throw new StampError('受け取りボーナスは0〜50個です', 400, ["settings"]);
  if (s.stampInterval !== undefined && (!s.stampInterval || !['none','same_day','hours'].includes(s.stampInterval.mode)
    || (s.stampInterval.mode === 'hours' && (!Number.isInteger(s.stampInterval.hours) || s.stampInterval.hours! < 1 || s.stampInterval.hours! > 23)))) throw new StampError('押印の間隔は1〜23時間です', 400, ["settings"]);
  try { new Intl.DateTimeFormat('en',{timeZone:s.timezone}).format(); } catch { throw new StampError('時間帯を確認してください'); }
  const ids=new Set<string>();
  for(const r of s.rewards) {
    stampId(r.id);if(ids.has(r.id)||typeof r.name!=='string'||!r.name.trim()||r.name.length>100||!Number.isSafeInteger(r.stamps)||r.stamps<1||r.stamps>10000)throw new StampError('特典を確認してください');ids.add(r.id);
  }
  for(const m of [...s.multipliers,...s.rankMultipliers]) {
    if(!m||(m.name!==undefined&&(typeof m.name!=='string'||!m.name.trim()||m.name.length>100))||(m.active!==undefined&&typeof m.active!=='boolean')||!Number.isFinite(m.multiplier)||m.multiplier<1||m.multiplier>100)throw new StampError('倍率を確認してください');
  }
  for(const m of s.multipliers) {
    if((m.from!==undefined&&!Number.isFinite(Date.parse(m.from)))||(m.to!==undefined&&!Number.isFinite(Date.parse(m.to)))||(m.from&&m.to&&Date.parse(m.from)>=Date.parse(m.to))
      ||(m.weekdays!==undefined&&(!Array.isArray(m.weekdays)||m.weekdays.some(x=>!Number.isInteger(x)||x<0||x>6)))
      ||(m.startMinute!==undefined&&(!Number.isInteger(m.startMinute)||m.startMinute<0||m.startMinute>1439))
      ||(m.endMinute!==undefined&&(!Number.isInteger(m.endMinute)||m.endMinute<1||m.endMinute>1440))
      ||((m.startMinute===undefined)!==(m.endMinute===undefined))||(m.startMinute!==undefined&&m.startMinute>=m.endMinute!)) throw new StampError('倍率の期間・曜日・時間を確認してください');
  }
  for(const r of s.rankMultipliers)if(typeof r.tagName!=='string'||!r.tagName.trim()||r.tagName.length>100)throw new StampError('ランクのタグ名を確認してください');
}
/** 基本→初回→時間の倍率（配列順）→最高ランク→切捨て→上限。店の暦で判定。 */
export function calculateVisitStamps(s:VisitStampSettings,amount:number,at:string,first:boolean,tagNames:string[],baseCount?:number):number {
  const date=new Date(at),parts=new Intl.DateTimeFormat('en-US',{timeZone:s.timezone,weekday:'short',hour:'numeric',minute:'numeric',hourCycle:'h23'}).formatToParts(date);
  const part=(key:string)=>parts.find(p=>p.type===key)!.value;
  const weekday=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(part('weekday')),minute=Number(part('hour'))*60+Number(part('minute'));
  const bonus=first?s.firstVisitBonus:0,after=s.stackingOrder==='multipliers_then_bonus';
  let count=(baseCount??(s.mode==='visit'?1:Math.floor(amount/s.amountUnit)))+(after?0:bonus);
  if(s.maxStackedStamps!==undefined)count=Math.min(s.maxPerVisit,count);
  for(const m of s.multipliers) if(m.active!==false&&(!m.from||date.getTime()>=Date.parse(m.from))&&(!m.to||date.getTime()<Date.parse(m.to))&&(!m.weekdays||m.weekdays.includes(weekday))
    &&(m.startMinute===undefined||(minute>=m.startMinute&&minute<m.endMinute!)))count*=m.multiplier;
  count*=Math.max(1,...s.rankMultipliers.filter(m=>m.active!==false&&tagNames.includes(m.tagName)).map(m=>m.multiplier));
  return Math.min(s.maxStackedStamps??s.maxPerVisit,Math.floor(count+(after?bonus:0)));
}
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
    WHERE e.card_id=w.card_id AND e.friend_id=w.friend_id AND (e.kind IN ('visit','manual','paper') OR (e.kind='restore' AND EXISTS(SELECT 1 FROM visit_stamp_issue_allocations bridge WHERE bridge.entry_id=e.id AND bridge.legacy_member_id IS NOT NULL AND bridge.kind<>'receipt'))) AND e.delta>0
    AND e.idempotency_key<>'@receipt-bonus' ORDER BY julianday(e.occurred_at),e.rowid LIMIT 1),?),'+9 hours') AS anchor))`,
    args:[`+${s.expiryMonths} months`,`+${s.expiryMonths+1} months`,at]};
}
/** 間隔は店頭QRだけ。制限なしでも日本時間で同日1回。 */
export function storefrontStampIntervalCondition(s:VisitStampSettings,at:string,exempt=true):{sql:string;args:unknown[]} {
 if(exempt)return {sql:'1=1',args:[]};
 const hours=s.stampInterval?.mode==='hours'?s.stampInterval.hours:undefined;
 return {sql:`NOT EXISTS(SELECT 1 FROM visit_stamp_entries e WHERE e.card_id=w.card_id AND e.friend_id=w.friend_id
 AND e.kind='visit' AND e.visit_key LIKE 'storefront:%' AND e.delta>0
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id AND r.kind='reverse')
 AND (date(e.occurred_at,'+9 hours')>=date(?,'+9 hours')${hours?' OR julianday(e.occurred_at)>julianday(?)-?/24.0':''}))`,args:hours?[at,at,hours]:[at]};
}

/** 共通カードの間隔は、その店で押した分だけを見る。店のカードは今までどおり全部を見る。 */
export function stampIntervalStore(s:VisitStampSettings,alias:string):{sql:string;args:unknown[]} {
 const accountId=(s.stampInterval as {accountId?:string}|undefined)?.accountId;
 return accountId?{sql:`${alias}.line_account_id=?`,args:[accountId]}:{sql:'1=1',args:[]};
}
/** 共通カードに加わる前に、その店の前のカードへ押した分。加わった日に、同じ店で続けて押せないようにする。 */
export function stampIntervalBefore(s:VisitStampSettings,friendId:string,at:string,storefront:boolean,exempt=false):{sql:string;args:unknown[]} {
 const interval=s.stampInterval as {mode:string;hours?:number;accountId?:string;before?:string[]}|undefined;
 if(exempt||!interval?.accountId||!interval.before?.length||(!storefront&&interval.mode==='none'))return {sql:'1=1',args:[]};
 const daily=storefront||interval.mode==='same_day',hours=interval.mode==='hours'?interval.hours!:0;
 return {sql:`NOT EXISTS(SELECT 1 FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE e.friend_id=? AND e.line_account_id=? AND COALESCE(c.series_id,c.id) IN(SELECT value FROM json_each(?))
 AND e.delta>0 AND ${storefront?"e.kind IN('visit','restore') AND substr(e.visit_key,1,11)='storefront:'":"e.kind IN('visit','manual','restore') AND e.idempotency_key<>'@receipt-bonus'"}
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id AND r.kind='reverse')
 AND (${daily?"date(e.occurred_at,'+9 hours')>=date(?,'+9 hours')":'0'}${hours?' OR julianday(e.occurred_at)>julianday(?)-?/24.0':''}))`,args:[friendId,interval.accountId,JSON.stringify(interval.before),...daily?[at]:[],...hours?[at,hours]:[]]};
}
/** 前の店のカードで最後に押した時刻。次に押せる時刻を出す時に使う。 */
export async function stampIntervalBeforeAt(db:D1Database,s:VisitStampSettings,friendId:string,storefront:boolean):Promise<string|null> {
 const interval=s.stampInterval as {accountId?:string;before?:string[]}|undefined;
 if(!interval?.accountId||!interval.before?.length)return null;
 return (await db.prepare(`SELECT MAX(e.occurred_at) AS at FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE e.friend_id=? AND e.line_account_id=? AND COALESCE(c.series_id,c.id) IN(SELECT value FROM json_each(?))
 AND e.delta>0 AND ${storefront?"e.kind IN('visit','restore') AND substr(e.visit_key,1,11)='storefront:'":"e.kind IN('visit','manual','restore') AND e.idempotency_key<>'@receipt-bonus'"}
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id AND r.kind='reverse')`).bind(friendId,interval.accountId,JSON.stringify(interval.before)).first<{at:string|null}>())?.at??null;
}
export function stampIntervalCondition(s:VisitStampSettings,at:string,exempt=false):{sql:string;args:unknown[]} {
  const interval=s.stampInterval;
  if(exempt||!interval||interval.mode==='none')return {sql:'1=1',args:[]};
  const store=stampIntervalStore(s,'e');
  const condition=interval.mode==='same_day'?`date(e.occurred_at,'+9 hours')>=date(?,'+9 hours')`:`julianday(e.occurred_at)>julianday(?)-?/24.0`;
  return {sql:`NOT EXISTS(SELECT 1 FROM visit_stamp_entries e WHERE e.card_id=w.card_id AND e.friend_id=w.friend_id AND ${store.sql}
    AND e.kind IN ('visit','manual') AND e.delta>0 AND e.idempotency_key<>'@receipt-bonus'
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id AND r.kind='reverse') AND ${condition})`,
    args:[...store.args,...interval.mode==='same_day'?[at]:[at,interval.hours!]]};
}
export function storedStampExpiry(s:VisitStampSettings):{sql:string;args:unknown[]} {
  if(s.expiryBasis==='none'||s.expiryMonths===null)return {sql:'NULL',args:[]};
  const expression=stampExpiryExpression({...s,expiryBasis:'first_visit'},'1970-01-01T00:00:00Z');
  // 最後からの期限だけは台帳のいちばん新しい押印を使う。押印が無い財布には期限を付けない。
  if(s.expiryBasis==='last_visit')expression.sql=expression.sql.replace('ORDER BY julianday(e.occurred_at),e.rowid','ORDER BY julianday(e.occurred_at) DESC,e.rowid DESC');
  expression.args[2]=null;return expression;
}
