import { resolveMileageSource } from './mileage-ec-source.js';
import { accountFeatureIsEnabled } from './feature-enforcement.js';

/** 関係する全店舗の調整可否と、その判定に使った状態を保存する。会員は多い店があるので店ごとの件数だけを持つ。 */
export async function prepareUnlinkMileageCapabilities(db:D1Database,uid:string,friendId:string) {
  const sql=`WITH linked AS (SELECT id,line_account_id FROM friends WHERE user_id=?) SELECT json_array(
    (SELECT json_group_array(json_array(id,line_account_id)) FROM (SELECT id,line_account_id FROM linked ORDER BY id)),
    (SELECT json_group_array(json_array(line_account_id,key,value)) FROM (SELECT line_account_id,key,value FROM account_settings WHERE line_account_id IN (SELECT line_account_id FROM linked) ORDER BY line_account_id,key)),
    (SELECT json_group_array(json_array(line_account_id,provider,status)) FROM (SELECT line_account_id,provider,status FROM ec_connectors WHERE line_account_id IN (SELECT line_account_id FROM linked) ORDER BY id)),
    (SELECT json_group_array(json_array(line_account_id,members)) FROM (SELECT f.line_account_id,COUNT(*) AS members FROM nen_ec_member_snapshots s JOIN friends f ON f.id=s.friend_id WHERE f.line_account_id IN (SELECT line_account_id FROM linked) GROUP BY f.line_account_id ORDER BY f.line_account_id))) AS value`;
  const snapshot=await db.prepare(sql).bind(uid).first<{value:string}>();
  const friends=await db.prepare('SELECT id,line_account_id FROM friends WHERE user_id=?').bind(uid).all<{id:string;line_account_id:string}>();
  const accounts=new Map<string,{adjustable:boolean;ec:boolean}>();
  for(const friend of friends.results) {
    if(accounts.has(friend.line_account_id)) continue;
    const ec=await resolveMileageSource(db,friend.line_account_id)==='ec';
    accounts.set(friend.line_account_id,{ec,adjustable:!ec && await accountFeatureIsEnabled(db,friend.line_account_id,'mileage')});
  }
  const detached=friends.results.some(f=>f.id===friendId && accounts.get(f.line_account_id)!.adjustable);
  const remaining=friends.results.some(f=>f.id!==friendId && accounts.get(f.line_account_id)!.adjustable);
  const ecNotice=[...accounts.values()].some(a=>a.ec) ? 'EC の残高は変わりません' : '';
  const guidance=remaining
    ? detached ? 'このまま解除する時は、解除した後にマイル明細の「増やす」「減らす」で調整してください' : '解除した後に、残る人のマイル明細の「減らす」で調整してください'
    : '残るマイルは、残る人の画面では調整できません';
  return {detached,remaining,ecNotice,guidance:guidance+'。'+ecNotice,guard:`(${sql})=?`,binds:[uid,snapshot!.value]};
}
