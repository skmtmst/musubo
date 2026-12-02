import { initialRestaurantStore } from './style-initial-store.js';
import { v1LocationName, type GoogleProfile } from './google-business-profile.js';
import { GOOGLE_PRIMARY_KEY, PROFILE_FOR_CONNECTION_SQL, googleConnectionPickSql } from './google-connection-primary.js';
import { isCustomerUri } from './style-starter-definition.js';
import { INITIAL_MENUS, RESTAURANT_GUIDE_MENUS, type RestaurantGuideMenu, initialMenuBounds, initialFormKey, initialMenuFormTargets, initialMenuIsDocument, initialMenuDestination, liffActionUrl, restaurantMenuLiffUrl, type AccountStyle, type InitialMenuTarget } from '@line-crm/shared';

export type StyleMenuButton = {label:string;feature:string;target?:InitialMenuTarget;actionType:string;actionData:string;intent:string;formId?:string|null;bounds?:{x:number;y:number;width:number;height:number};ready?:boolean;reason?:string;destination?:string};
export type PlannedInitialForms = Map<string,string>;
type FormTarget = {id:string;is_active:number;status:string;current_published_version_id:string|null};
async function formTarget(db:D1Database,account:string,style:AccountStyle,target:InitialMenuTarget,planned?:PlannedInitialForms):Promise<FormTarget|null> {
 const key=initialFormKey(style,target), id=planned?.get(key);
 if(id)return {id,is_active:0,status:'active',current_published_version_id:null};
 return db.prepare(`SELECT f.id,f.is_active,f.status,f.current_published_version_id FROM style_starter_items i JOIN forms f ON f.id=i.target_id
   WHERE i.line_account_id=? AND i.item_key=? AND i.kind='form' AND f.status!='archived'
   AND EXISTS(SELECT 1 FROM form_accounts a WHERE a.form_id=f.id AND a.line_account_id=?)
   AND (SELECT COUNT(*) FROM form_accounts a WHERE a.form_id=f.id)=1`).bind(account,key,account).first<FormTarget>();
}
async function restaurantToken(db: D1Database, storeId: string | null, planned?: PlannedInitialForms): Promise<string | null> {
  const prepared = planned?.get('restaurant-history-token');
  if (prepared) return prepared;
  if (!storeId) return null;
  const link = await db.prepare('SELECT token FROM rt_reservation_links WHERE store_id=?').bind(storeId).first<{ token: string }>();
  return link?.token ?? null;
}

function publishableMapsUrl(value: unknown): string | null {
  const url = typeof value === 'string' ? value.trim() : '';
  return url.length <= 1000 && isCustomerUri(url) ? url : null;
}

async function initialAccessMapsUrl(db: D1Database, storeId: string, accountId: string): Promise<string | null> {
  const connection = await db
    .prepare(googleConnectionPickSql('c.id, c.status, c.line_account_id, c.location_name, c.location_maps_url'))
    .bind(storeId, GOOGLE_PRIMARY_KEY)
    .first<{ id: string; status: string; line_account_id: string | null; location_name: string | null; location_maps_url: string | null }>();
  if (connection?.status !== 'connected' || !connection.location_name ||
      (connection.line_account_id !== null && connection.line_account_id !== accountId)) return null;

  const connectionUrl = publishableMapsUrl(connection.location_maps_url);
  if (connectionUrl) return connectionUrl;

  const cached = await db
    .prepare(`SELECT location_name, profile_json ${PROFILE_FOR_CONNECTION_SQL}`)
    .bind(storeId, connection.id)
    .first<{ location_name: string; profile_json: string }>();
  if (cached?.location_name !== connection.location_name) return null;
  try {
    const profile = (JSON.parse(cached.profile_json) as { profile?: GoogleProfile }).profile;
    if (profile?.name !== v1LocationName(connection.location_name)) return null;
    const profileUrl = publishableMapsUrl(profile.mapsUri);
    if (profileUrl) return profileUrl;

    const address = profile.address;
    const lines = address?.addressLines.filter(line => line.trim()) ?? [];
    if (!lines.length) return null;
    const addressText = [address?.postalCode, address?.administrativeArea, address?.locality, ...lines]
      .filter(Boolean).join(' ');
    const query = [profile.title, addressText].filter(Boolean).join(', ');
    return publishableMapsUrl(`https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query })}`);
  } catch {
    return null;
  }
}
/** 1面も詰め直さない。準備中の移動先は未設定の下書きに保ち、公開の門で止める。 */
export async function initialMenuButtons(db:D1Database,account:string,style:AccountStyle,planned?:PlannedInitialForms,preset?:RestaurantGuideMenu):Promise<StyleMenuButton[]> {
 const line=await db.prepare('SELECT liff_id FROM line_accounts WHERE id=? AND is_active=1 AND archived_at IS NULL').bind(account).first<{liff_id:string|null}>();
 const base=line?.liff_id?`https://liff.line.me/${encodeURIComponent(line.liff_id)}`:'';
 const forms=new Set(initialMenuFormTargets(style));
 const needsAccessMap = Boolean(preset && RESTAURANT_GUIDE_MENUS[preset].areas.some(area => area.target === 'access'));
 const storeId = style === 'restaurant' && (base || needsAccessMap) ? await initialRestaurantStore(db, account) : null;
 const [token, accessMapsUrl] = await Promise.all([
   style === 'restaurant' && base ? restaurantToken(db, storeId, planned) : null,
   needsAccessMap && storeId ? initialAccessMapsUrl(db, storeId, account) : null,
 ]);
 const buttons = await Promise.all(INITIAL_MENUS[style].buttons.map(async (button,index) => {
   let actionData='',formId:string|null=null,intent='url',ready=false,reason='LINEのページを設定してください';
   if(forms.has(button.target)) {
     const form=await formTarget(db,account,style,button.target,planned);formId=form?.id??null;
     if(!initialMenuIsDocument(button.target))intent='form';
     if(base&&form) actionData=initialMenuIsDocument(button.target)?`${base}/information/${encodeURIComponent(form.id)}`:liffActionUrl({kind:'form',liffId:line!.liff_id!,formId:form.id});
     ready=!!actionData && form?.is_active===1 && form.status==='active' && !!form.current_published_version_id;
     reason=form?'ページの内容を確認して公開してください':'初期セットを保存するとページの下書きが入ります';
   } else if (style === 'restaurant' && button.target === 'menu') {
     if (line?.liff_id && token) actionData = restaurantMenuLiffUrl({ liffId: line.liff_id, token });
     ready = Boolean(actionData);
     if (base) reason = '料理メニューを表示する店舗を確認してください';
   } else if(base) {
     if (button.target === 'history') {
       if (style === 'restaurant' && token) {
         actionData = `${base}/?${new URLSearchParams({ page: 'restaurant', token, view: 'mine' })}`;
       } else if (style === 'lesson') {
         actionData = `${base}/events/me`;
       } else if (style !== 'restaurant') {
         actionData = liffActionUrl({ kind: 'booking_history', liffId: line!.liff_id! });
       }
     } else if(button.target==='classes'||button.target==='schedule')actionData=`${base}/events`;
     else if(button.target==='mypage')actionData=`${base}/mypage`;
     ready=!!actionData; reason='店舗とLINEのページを確認してください';
   }
   return {...button,actionType:'uri',actionData,intent,formId,bounds:initialMenuBounds(index),ready,reason,destination:initialMenuDestination(style,button.target)};
 }));
 if (!preset) return buttons;

 const history = buttons.find(button => button.target === 'history')?.actionData;
 const bookingUrl = history ? new URL(history) : null;
 bookingUrl?.searchParams.delete('view');
 return RESTAURANT_GUIDE_MENUS[preset].areas.map(({ target, ...bounds }) => {
   const button = buttons.find(item => item.target === target);
   if (target === 'booking' && button) {
     const actionData = bookingUrl?.toString() ?? '';
     return { ...button, bounds, actionData, intent: 'url', formId: null, ready: Boolean(actionData), destination: 'LINEで席を予約' };
   }
   if (target === 'access' && button && accessMapsUrl) {
     return { ...button, bounds, actionData: accessMapsUrl, intent: 'url', formId: null, ready: true, reason: undefined, destination: 'Google マップ' };
   }
   if (button) return { ...button, bounds };
   const label = target === 'coupon' ? 'クーポン' : target === 'stamp' ? 'ショップカード' : 'お電話';
   const actionData = target === 'stamp' && line?.liff_id ? liffActionUrl({ kind: 'visit_stamp', liffId: line.liff_id }) : '';
   return { label, feature: target, bounds, actionType: 'uri', actionData, intent: 'url',
     ready: Boolean(actionData), reason: '公開前にボタンの行き先を設定してください', destination: label };
 });
}
