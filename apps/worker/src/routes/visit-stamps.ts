import { hasStaffAccess } from '@line-crm/shared';
import {stampNotifySettings,saveStampNotifySettings} from '../services/visit-stamp-notify-settings.js';
import {useLegacyStampCorrection} from '../services/visit-stamp-legacy-use.js';
import {transferLegacyStampCorrection} from '../services/visit-stamp-legacy-extra.js';
import {withLegacyRefunds} from '../services/visit-stamp-legacy-refunds.js';
import {requireStampPublication,STAMP_NEXT_TIER_NOT_READY,requireStampClient,stampClientCompatible,STAMP_MILESTONE_CONTRACT} from '../services/visit-stamp-api-contract.js';
import {latestStampCard,rawStampCard,readStampCardState,stampProgramCards} from '../services/visit-stamp-definition-read.js';
import {groupCardWithin,refuseGroupCardEdit,refuseGroupStores,replacedByGroupCard,stampCardViewAt} from '../services/visit-stamp-group-read.js';
import {hasLeftoverRewards,leftoverStampCards} from '../services/visit-stamp-group-leftover.js';
import {stampPlacesAt} from '../services/visit-stamp-group-places.js';
import {prepareGroupStamp} from '../services/visit-stamp-group-transfer.js';
import {requireHqMediaAuthority} from '../services/hq-media-authority.js';
import {stampIssueHistory,stampOwnedOperation,stampEntryAllocations} from '../services/visit-stamp-history.js';
import { verifyLineIdToken } from '../services/line-id-token-verify.js';
import { UnexpectedRouteError } from '../lib/unhandled-error.js';
import { parseOffsetPaging, buildOffsetListResponse } from '../lib/list-paging.js';
import { sqlIdSet } from '@line-crm/db/id-queries';
import { issueStampQr, storefrontQr, stampQrStatus, revokeStampQr, redeemStampQr } from '../services/visit-stamp-qr.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { featureJobCanRun } from '../services/feature-enforcement.js';
import { Hono, type Context } from 'hono';
import type { Env } from '../worker-env.js';
import type { VisitStampCardInput, VisitStampLiffCardItem, VisitStampQrInput, VisitStampEntry } from '@line-crm/shared';
import { dbFor } from '../services/db-router.js';
import { saveStampCardWithNextTier, findCreatedStampCard, stampRequestKey } from '../services/visit-stamp-definition-save.js';
import { requireRole } from '../middleware/role-guard.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { isStoreDeviceContext } from '../middleware/store-device-guard.js';
import {
  buildStoreDeviceMutationAuditStatement,
  requireStoreDeviceOperatorForLineAccountIfDevice,
} from '../services/store-device-operator.js';
import { getAccountSetting, getLineAccountById, getStaffById, setAccountSetting } from '@line-crm/db';
import { enableLiffQrReader } from '../services/line-account-connect.js';
import { StampError, stampId, stampCard, readStampCard, saveStampCard, stampWallet, inspectStampWallet, stampEntries, grantStamps, reverseStampEntry,
  setStampPin, stampPinStatuses, revokeStampWallet, currentStampTier, currentStampTierCardId, stampTierPassed, stampFriend, offerStampReward, useStampReward, applyPaperStamps, getStampVisit, reconcileStampVisit, stampCardLocked, ensureMilestoneSlotCount, switchStampProgramToMilestone, upstreamLegacySwitchStatements } from '../services/visit-stamps.js';

export const visitStamps=new Hono<Env>();
visitStamps.use('/api/visit-stamps/*',async(c,next)=>{c.header('Cache-Control','private, no-store');await next();});
visitStamps.use('/api/liff/visit-stamps/*',async(c,next)=>{c.header('Cache-Control','private, no-store');await next();});
visitStamps.onError((e, c) => {
  if (!(e instanceof StampError)) throw new UnexpectedRouteError(c, { success: false, error: 'スタンプの処理を確認できません' });
  return inputError(c, { success: false, ...((e.status === 400 || e.status === 422) ? { fields: e.fields } : {}), error: e.message, ...(e.code?{code:e.code}:{}), ...(e.operationId?{operationId:e.operationId}:{}) }, e.status);
});
const canMoveStamps=(c:Context<Env>)=>hasStaffAccess(c.get('staff'),'/visit-stamps')||(isStoreDeviceContext(c)&&hasStaffAccess(c.get('staff'),'/restaurant-test/reservations'));
const tenant=(c:Context<Env>)=>{const t=c.get('staff')?.tenantId;if(!t)throw new StampError('ログインが必要です',401);return t;};
export async function account(c:Context<Env>,id:unknown) {
  const a=stampId(id);const db=dbFor(c.env),row=await db.prepare('SELECT tenant_id FROM line_accounts WHERE id=?').bind(a).first<{tenant_id:string}>();
  if(!row||row.tenant_id!==tenant(c)||!(await getVisibleLineAccountScope(db,c.get('staff'))).ids.includes(a))throw new StampError('この店舗の権限がありません',403);
  if(!await featureJobCanRun(db,{accountId:a,featureId:'visit_stamps',job:'visit stamps'}))throw new StampError('来店スタンプは停止中です',403);return a;
}
export async function body(c:Context<Env>):Promise<Record<string,unknown>> {
  const input=await c.req.json().catch(()=>null);if(!input||typeof input!=='object'||Array.isArray(input))throw new StampError('入力を確認してください');return input;
}
export async function backgroundImage(c:Context<Env>,input:Pick<VisitStampCardInput,'settings'>) {
  const value=input.settings?.backgroundImageUrl;if(!value)return;
  let url:URL;try{url=new URL(value);}catch{throw new StampError('アップロードした背景画像を選んでください');}
  const origin=new URL(c.env.WORKER_URL||c.req.url).origin;
  if(url.origin!==origin||url.search||url.hash||!/^\/images\/[\w-]+\.(jpg|png)$/.test(url.pathname))throw new StampError('アップロードしたJPG・PNGの背景画像を選んでください');
  const object=await c.env.IMAGES.head(url.pathname.slice('/images/'.length));
  if(!object||object.size>3*1024*1024||!['image/jpeg','image/png'].includes(object.httpMetadata?.contentType??''))throw new StampError('背景画像はJPG・PNG、3MBまでです');
}
visitStamps.use('/api/visit-stamps/*',requireRole('owner','admin','staff'));
visitStamps.use('/api/visit-stamps/*',async(c,next)=>{tenant(c);if(!['GET','HEAD','OPTIONS'].includes(c.req.method)){if(c.get('staff')?.readOnly)throw new StampError('閲覧のみの権限です',403);}await next();});
visitStamps.get('/api/visit-stamps/notification-settings',async c=>c.json({success:true,data:await stampNotifySettings(dbFor(c.env),await account(c,c.req.query('accountId')))}));
visitStamps.put('/api/visit-stamps/notification-settings',requireRole('owner','admin'),inputJsonBoundary(),async c=>{const b=await body(c);return c.json({success:true,data:await saveStampNotifySettings(dbFor(c.env),await account(c,b.accountId),b)});});
/** 読み取りをオンにした LIFF の番号。LIFF を替えた時は、もう一度オンにする。 */
const QR_READER_KEY='visit_stamp_qr_reader_liff';
visitStamps.post('/api/visit-stamps/qr-reader',requireRole('owner','admin'),inputJsonBoundary(),async c=>{
  const db=dbFor(c.env),id=await account(c,(await body(c)).accountId),shop=await getLineAccountById(db,id);
  if(!shop?.liff_id||!shop.login_channel_id||!shop.login_channel_secret)return c.json({success:true,data:{enabled:false}});
  if(await getAccountSetting(db,id,QR_READER_KEY)===shop.liff_id)return c.json({success:true,data:{enabled:true}});
  const enabled=await enableLiffQrReader({loginChannelId:shop.login_channel_id,loginChannelSecret:shop.login_channel_secret,liffId:shop.liff_id});
  if(enabled)await setAccountSetting(db,id,QR_READER_KEY,shop.liff_id);
  return c.json({success:true,data:{enabled}});
});
visitStamps.get('/api/visit-stamps/cards',async c=>{
  const milestoneEnabled=c.env.VISIT_STAMP_MILESTONE_ENABLED==='true';
  const scope=await getVisibleLineAccountScope(dbFor(c.env),c.get('staff'));
  const storeDevice=isStoreDeviceContext(c);
  const requestedAccount=storeDevice&&c.req.query('accountId')?await account(c,c.req.query('accountId')):null;
  const targetAccountIds=requestedAccount?[requestedAccount]:scope.ids;
  if(!targetAccountIds.length)return c.json({success:true,data:[],milestoneEnabled});
  const rows=(await dbFor(c.env).prepare(`SELECT DISTINCT c.id FROM visit_stamp_cards c JOIN visit_stamp_card_accounts a ON a.card_id=c.id
    WHERE c.is_current=1 AND c.tenant_id=? AND a.line_account_id IN (${sqlIdSet(targetAccountIds).sql})
    AND (c.group_policy_json IS NOT NULL OR NOT EXISTS(SELECT 1 FROM visit_stamp_group_stores s WHERE s.line_account_id=a.line_account_id))`).bind(tenant(c),...sqlIdSet(targetAccountIds).binds).all<{id:string}>()).results;
  const data=[];for(const r of rows){const row=await stampCard(dbFor(c.env),r.id,tenant(c)),card=await readStampCard(dbFor(c.env),row);const view=storeDevice&&requestedAccount?{...await stampCardViewAt(dbFor(c.env),card,requestedAccount),...(row.group_policy_json?{shared:true}:{})}:row.group_policy_json?groupCardWithin(card,targetAccountIds):card;data.push(storeDevice?{...view,accountIds:view.accountIds.filter(id=>targetAccountIds.includes(id))}:view);}
  return c.json({success:true,data,milestoneEnabled});
});
visitStamps.post('/api/visit-stamps/cards',requireRole('owner','admin'),inputJsonBoundary(), async c=>{
  const rawInput=await body(c) as unknown as VisitStampCardInput;
  const milestoneEnabled=c.env.VISIT_STAMP_MILESTONE_ENABLED==='true';
  const rawNext=(rawInput as {next?:unknown}).next as VisitStampCardInput|undefined;
  const next=rawNext!==undefined&&rawNext&&typeof rawNext==='object'&&milestoneEnabled
    ?{...rawNext,rewardRule:'milestone' as const,settings:ensureMilestoneSlotCount(rawNext.settings)}
    :rawNext;
  const input=milestoneEnabled
    ?{...rawInput,rewardRule:'milestone' as const,settings:ensureMilestoneSlotCount(rawInput.settings),...(rawNext!==undefined?{next}:{})}
    :rawInput;
  if(input.rewardRule==='milestone'||(next&&typeof next==='object'&&next.rewardRule==='milestone'))requireStampPublication(c.env.VISIT_STAMP_MILESTONE_ENABLED,c.req.header('X-Visit-Stamp-Contract'));
  await backgroundImage(c,input);
  if(!Array.isArray(input.accountIds))throw new StampError('押せる店舗を選んでください');for(const a of input.accountIds)await account(c,a);
  await refuseGroupStores(dbFor(c.env),input.accountIds);
  // 送信の鍵（画面が下書きを開いた時の UUID）。同じ鍵のカードが既にあれば作らず、今の内容と「すでに作られている」印を返す。
  const db=dbFor(c.env),key=stampRequestKey(input as unknown as Record<string,unknown>);
  if(key){const found=await findCreatedStampCard(db,tenant(c),key,input,(await getVisibleLineAccountScope(db,c.get('staff'))).ids);
    if(found)return c.json({success:true,data:found.card,alreadyCreated:true,sameInput:found.sameInput});}
  // 新しいカードと、その次の種類のカードを一緒に作る（next がある時）。両方を1つの batch で書く。
  if(next!==undefined){
    if(!next||typeof next!=='object'||!Array.isArray(next.accountIds))throw new StampError('押せる店舗を選んでください');
    await backgroundImage(c,next);for(const a of next.accountIds)await account(c,a);
    const saved=await saveStampCardWithNextTier(db,tenant(c),{newId:key??crypto.randomUUID()},input,next);
    return c.json({success:true,data:saved.card,nextCard:saved.nextCard},201);
  }
  return c.json({success:true,data:await saveStampCard(db,tenant(c),input,undefined,key)},201);
});
/** 次の種類のカードを作り、元カードの「次のカード」にする。元カードの版が合う時だけ、1つの batch で両方を書く。 */
visitStamps.post('/api/visit-stamps/cards/:id/next-tier',requireRole('owner','admin'),inputJsonBoundary(), async c=>{
  const db=dbFor(c.env),b=await body(c),old=await readStampCard(db,await stampCard(db,c.req.param('id'),tenant(c)));
  const milestoneEnabled=c.env.VISIT_STAMP_MILESTONE_ENABLED==='true';
  const rawParent=b.card as VisitStampCardInput,rawNext=b.next as VisitStampCardInput;
  const parent=rawParent&&typeof rawParent==='object'&&milestoneEnabled?{...rawParent,rewardRule:'milestone' as const,settings:ensureMilestoneSlotCount(rawParent.settings)}:rawParent;
  const next=rawNext&&typeof rawNext==='object'&&milestoneEnabled?{...rawNext,rewardRule:'milestone' as const,settings:ensureMilestoneSlotCount(rawNext.settings)}:rawNext;
  if(parent?.rewardRule==='milestone'||next?.rewardRule==='milestone')requireStampPublication(c.env.VISIT_STAMP_MILESTONE_ENABLED,c.req.header('X-Visit-Stamp-Contract'),false,STAMP_NEXT_TIER_NOT_READY);
  if(!parent||typeof parent!=='object'||!next||typeof next!=='object'||!Array.isArray(parent.accountIds)||!Array.isArray(next.accountIds))throw new StampError('押せる店舗を選んでください');
  await backgroundImage(c,parent);await backgroundImage(c,next);
  for(const a of new Set([...old.accountIds,...parent.accountIds,...next.accountIds]))await account(c,a);
  await refuseGroupCardEdit(db,c.req.param('id'));await refuseGroupStores(db,[...old.accountIds,...parent.accountIds,...next.accountIds]);
  // 元カードが旧ルールなら、上流の旧ルールのカードも同じ書き込みで新ルールへ替え、組が混ざった状態を作らない。
  const programSwitch=parent.rewardRule==='milestone'?await upstreamLegacySwitchStatements(db,c.req.param('id'),tenant(c)):[];
  const saved=await saveStampCardWithNextTier(db,tenant(c),{id:c.req.param('id')},parent,next,programSwitch);
  return c.json({success:true,data:saved},201);
});
visitStamps.put('/api/visit-stamps/cards/:id',requireRole('owner','admin'),inputJsonBoundary(), async c=>{
  const db=dbFor(c.env),old=await readStampCard(db,await stampCard(db,c.req.param('id'),tenant(c))),input=await body(c) as unknown as VisitStampCardInput;
  if(input.rewardRule==='milestone'){
    const alreadySwitched=(await stampProgramCards(db,c.req.param('id'))).every(card=>card.reward_rule==='milestone');
    requireStampPublication(c.env.VISIT_STAMP_MILESTONE_ENABLED,c.req.header('X-Visit-Stamp-Contract'),alreadySwitched);
  }
  await backgroundImage(c,input);
  if(!Array.isArray(input.accountIds))throw new StampError('押せる店舗を選んでください');for(const a of [...old.accountIds,...input.accountIds])await account(c,a);
  await refuseGroupCardEdit(db,c.req.param('id'));await refuseGroupStores(db,[...old.accountIds,...input.accountIds]);
  if(input.rewardRule==='milestone'){
    const res=await switchStampProgramToMilestone(db,c.req.param('id'),{cardId:c.req.param('id'),tenantId:tenant(c),input});
    return c.json({success:true,data:res.card!});
  }
  return c.json({success:true,data:await saveStampCard(db,tenant(c),input,c.req.param('id'))});
});
visitStamps.get('/api/visit-stamps/cards/:id/wallet',async c=>{
  const a=await account(c,c.req.query('accountId')),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));const friend=stampId(c.req.query('friendId'));
  if(canMoveStamps(c))await prepareGroupStamp(db,a,friend);
  await requireStampClient(db,c.req.param('id'),friend,a,c.req.header('X-Visit-Stamp-Contract'));
  const wallet=await inspectStampWallet(db,c.req.param('id'),friend,a);
  const allEntries=await stampEntries(db,c.req.param('id'),friend,a,wallet.friendId);
  const entries=isStoreDeviceContext(c)?allEntries.filter(item=>item.accountId===a):allEntries;
  return c.json({success:true,data:{wallet,entries}});
});
visitStamps.post('/api/visit-stamps/cards/:id/grants',requireRole('owner','admin','staff'),inputJsonBoundary(), async c=>{
  const b=await body(c),a=await account(c,b.accountId),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));
  const opCheck=await requireStoreDeviceOperatorForLineAccountIfDevice(c,a);
  if(!opCheck.ok)return opCheck.response;
  await prepareGroupStamp(db,a,stampId(b.friendId));
  // 種類のカードは、友だちが今使っている種類に押す。
  await requireStampClient(db,c.req.param('id'),stampId(b.friendId),a,c.req.header('X-Visit-Stamp-Contract'));
  const cardId=await currentStampTierCardId(db,c.req.param('id'),stampId(b.friendId));
  const actorId=opCheck.operator?.id??c.get('staff')!.id;
  const auditGuard=opCheck.operator?{
    sql:'1=1',
    args:[] as unknown[],
    acceptedStatements:(entryId:string)=>[
      buildStoreDeviceMutationAuditStatement(c,db,{
        operator:opCheck.operator!,
        targetId:entryId,
        guard:{sql:'changes() > 0',params:[]},
      }),
    ],
  }:undefined;
  return c.json({success:true,data:await grantStamps(db,{cardId,friendId:stampId(b.friendId),accountId:a,count:b.count as number,reason:b.reason as string,actorId,requestId:stampId(b.requestId),kind:b.source==='paper'?'paper':'manual'},auditGuard)});
});
visitStamps.post('/api/visit-stamps/entries/:id/reverse',requireRole('owner','admin'),inputJsonBoundary(), async c=>{
  const b=await body(c),db=dbFor(c.env),entry=await db.prepare('SELECT line_account_id FROM visit_stamp_entries WHERE id=?').bind(c.req.param('id')).first<{line_account_id:string}>();
  if(!entry)throw new StampError('記録が見つかりません',404);await account(c,entry.line_account_id);
  return c.json({success:true,data:await reverseStampEntry(db,c.req.param('id'),tenant(c),c.get('staff')!.id,b.reason as string)});
});
visitStamps.put('/api/visit-stamps/pins/:staffId',requireRole('owner','admin'),inputJsonBoundary(), async c=>{
  const b=await body(c),a=await account(c,b.accountId),db=dbFor(c.env),member=await getStaffById(db,stampId(c.req.param('staffId')));
  if(!member||!member.is_active||member.tenant_id!==tenant(c)||member.access_level==='read_only'||!(await getVisibleLineAccountScope(db,{
    id:member.id,name:member.name,role:member.role,tenantId:member.tenant_id,readOnly:false,accountScope:member.account_scope??'all',
  } as Env['Variables']['staff'])).ids.includes(a))throw new StampError('店員の所属店舗を確認してください',403);
  await setStampPin(db,a,member.id,b.pin as string);return c.json({success:true,data:{staffId:member.id,accountId:a,configured:true}});
});
visitStamps.get('/api/visit-stamps/pins',requireRole('owner','admin'),async c=>{
  const a=await account(c,c.req.query('accountId'));return c.json({success:true,data:await stampPinStatuses(dbFor(c.env),a)});
});
visitStamps.get('/api/visit-stamps/cards/:id/current',async c=>{
  const a=await account(c,c.req.query('accountId')),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));const friend=stampId(c.req.query('friendId'));
  await stampFriend(db,c.req.param('id'),friend,a);if(canMoveStamps(c))await prepareGroupStamp(db,a,friend);return c.json({success:true,data:await currentStampTier(db,c.req.param('id'),friend)});
});
visitStamps.post('/api/visit-stamps/cards/:id/wallets/:friendId/revoke',requireRole('owner','admin'),inputJsonBoundary(), async c=>{
  const b=await body(c),a=await account(c,b.accountId),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));
  // 共通カードの失効は、統括に入れる人だけ。
  if((await latestStampCard(db,c.req.param('id'),tenant(c))).group_policy_json){const refused=await requireHqMediaAuthority(c,async()=>{});if(refused)return refused;}
  return c.json({success:true,data:await revokeStampWallet(db,{cardId:c.req.param('id'),friendId:stampId(c.req.param('friendId')),accountId:a,actorId:c.get('staff')!.id,requestId:stampId(b.requestId),issuedCardId:typeof b.issuedCardId==='string'?b.issuedCardId:undefined})});
});
visitStamps.get('/api/visit-stamps/paper-requests',async c=>{
  const a=await account(c,c.req.query('accountId'));
  return c.json({success:true,data:(await dbFor(c.env).prepare('SELECT * FROM visit_stamp_paper_requests WHERE line_account_id=? ORDER BY created_at DESC LIMIT 200').bind(a).all()).results});
});
visitStamps.post('/api/visit-stamps/paper-requests/:id/review',requireRole('owner','admin','staff'),inputJsonBoundary(), async c=>{
  const b=await body(c),db=dbFor(c.env),r=await db.prepare('SELECT line_account_id FROM visit_stamp_paper_requests WHERE id=?').bind(c.req.param('id')).first<{line_account_id:string}>();
  if(!r)throw new StampError('申請が見つかりません',404);await account(c,r.line_account_id);
  if(!['approve','reject'].includes(b.action as string))throw new StampError('承認か却下を選んでください');
  return c.json({success:true,data:await applyPaperStamps(db,c.req.param('id'),tenant(c),c.get('staff')!.id,b.action==='approve',b.reason as string)});
});
visitStamps.post('/api/visit-stamps/visits/:kind/:id/checkout',requireRole('owner','admin','staff'),inputJsonBoundary(), async c=>{
  const b=await body(c),kind=c.req.param('kind') as 'restaurant'|'booking',db=dbFor(c.env),visit=await getStampVisit(db,kind,c.req.param('id'));
  if(!visit)throw new StampError('来店が見つかりません',404);await account(c,visit.account_id);if(!visit.visited)throw new StampError('来店済みの記録だけ会計できます',409);
  if(!Number.isSafeInteger(b.amount)||(b.amount as number)<0||(b.amount as number)>100000000)throw new StampError('会計金額を確認してください');
  const saved=await db.prepare('INSERT OR IGNORE INTO visit_stamp_checkouts(kind,visit_id,line_account_id,amount,recorded_by) VALUES(?,?,?,?,?)').bind(kind,visit.id,visit.account_id,b.amount,c.get('staff')!.id).run();
  const prior=await db.prepare('SELECT amount FROM visit_stamp_checkouts WHERE kind=? AND visit_id=?').bind(kind,visit.id).first<{amount:number}>();
  if(prior!.amount!==b.amount)throw new StampError('会計済みです。押印の取消後に手動で訂正してください',409);
  await reconcileStampVisit(db,kind,visit.id);return c.json({success:true,data:{visitId:visit.id,amount:b.amount,recorded:true}});
});
visitStamps.get('/api/visit-stamps/cards/:id/storefront-qr',requireRole('owner','admin'),async c=>{
  if(c.get('staff')?.readOnly)throw new StampError('閲覧のみの権限では店頭QRを表示できません',403);
  const a=await account(c,c.req.query('accountId')),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));
  return c.json({success:true,data:await storefrontQr(db,c.req.param('id'),a)});
});
visitStamps.post('/api/visit-stamps/cards/:id/storefront-qr',requireRole('owner','admin'),inputJsonBoundary(),async c=>{
  const b=await body(c),a=await account(c,b.accountId),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));
  return c.json({success:true,data:await issueStampQr(db,c.req.param('id'),a,c.get('staff')!.id,'storefront',b as unknown as VisitStampQrInput)});
});
visitStamps.post('/api/visit-stamps/cards/:id/staff-qr',requireRole('owner','admin','staff'),inputJsonBoundary(),async c=>{
  const b=await body(c);
  if(isStoreDeviceContext(c)&&b.amount!==undefined)return c.json({success:false,error:'この端末では会計金額を指定できません'},403);
  const a=await account(c,b.accountId),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));
  const opCheck=await requireStoreDeviceOperatorForLineAccountIfDevice(c,a);
  if(!opCheck.ok)return opCheck.response;
  const actorId=opCheck.operator?.id??c.get('staff')!.id;
  const auditStmts=opCheck.operator?(qrId:string)=>[buildStoreDeviceMutationAuditStatement(c,db,{operator:opCheck.operator!,targetId:qrId,guard:{sql:'changes() > 0',params:[]}})]:undefined;
  return c.json({success:true,data:await issueStampQr(db,c.req.param('id'),a,actorId,'staff',b as unknown as VisitStampQrInput,auditStmts)});
});
visitStamps.get('/api/visit-stamps/staff-qr/:id',requireRole('owner','admin','staff'),async c=>{
  const a=await account(c,c.req.query('accountId'));
  const opCheck=await requireStoreDeviceOperatorForLineAccountIfDevice(c,a);
  if(!opCheck.ok)return opCheck.response;
  return c.json({success:true,data:await stampQrStatus(dbFor(c.env),c.req.param('id'),a,opCheck.operator?.id??c.get('staff')!.id)});
});
visitStamps.delete('/api/visit-stamps/staff-qr/:id',requireRole('owner','admin','staff'),async c=>{
  const a=await account(c,c.req.query('accountId')),db=dbFor(c.env);
  const opCheck=await requireStoreDeviceOperatorForLineAccountIfDevice(c,a);
  if(!opCheck.ok)return opCheck.response;
  const auditStmts=opCheck.operator?(qrId:string)=>[buildStoreDeviceMutationAuditStatement(c,db,{operator:opCheck.operator!,targetId:qrId,guard:{sql:'changes() > 0',params:[]}})]:undefined;
  return c.json({success:true,data:await revokeStampQr(db,c.req.param('id'),a,opCheck.operator?.id??c.get('staff')!.id,auditStmts)});
});
// LIFFはIDトークンの対象チャンネルを指定店舗のlogin_channel_idに固定する。
async function customer(c:Context<Env>,qr=false) {
  const a=stampId(c.req.query('accountId')),db=dbFor(c.env);
  const shop=await db.prepare('SELECT id,tenant_id,login_channel_id FROM line_accounts WHERE id=? AND is_active=1 AND archived_at IS NULL').bind(a).first<{tenant_id:string;login_channel_id:string|null}>();
  const token=c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if(!token||!shop?.login_channel_id)throw new StampError('LINEの本人確認が必要です',401);
  const identity=await verifyLineIdToken(token,shop.login_channel_id,{timeoutMs:10000});
  if(!identity?.sub)throw new StampError('LINEの本人確認が必要です',401);
  const friend=await db.prepare('SELECT id FROM friends WHERE line_account_id=? AND line_platform_user_id=? AND is_following=1').bind(a,identity.sub).first<{id:string}>();
  if(!friend)throw new StampError(qr?'友だち追加が必要です':'友だちの確認が必要です',403);
  if(!await featureJobCanRun(db,{accountId:a,featureId:'visit_stamps',job:'visit stamps'}))throw new StampError('来店スタンプは停止中です',403);await prepareGroupStamp(db,a,friend.id);return {db,a,friendId:friend.id,tenantId:shop.tenant_id};
}
visitStamps.post('/api/liff/visit-stamps/qr/redeem',inputJsonBoundary(),async c=>{
  c.header('Cache-Control','private, no-store');
  try {
    const x=await customer(c,true),b=await body(c);
    const qr=typeof b.token==='string'?await x.db.prepare('SELECT card_id FROM visit_stamp_qr_codes WHERE token=? AND line_account_id=?').bind(b.token,x.a).first<{card_id:string}>():null;
    if(qr)await requireStampClient(x.db,qr.card_id,x.friendId,x.a,c.req.header('X-Visit-Stamp-Contract'));
    const result=await redeemStampQr(x.db,x.a,x.friendId,b.token,stampId(b.requestId),typeof b.visitId==='string'?b.visitId:undefined);
    return c.json({success:true,data:'card' in result?await (await stampPlacesAt(x.db,x.a)).seen(result):result});
  } catch(e) {
    if(e instanceof StampError&&e.message==='友だち追加が必要です')return c.json({success:true,data:{status:'friend_required'}});
    throw e;
  }
});
visitStamps.get('/api/liff/visit-stamps/cards',async c=>{
  const contract=c.req.header('X-Visit-Stamp-Contract'),milestone=contract===STAMP_MILESTONE_CONTRACT;
  const x=await customer(c),rows=(await x.db.prepare('SELECT a.card_id FROM visit_stamp_card_accounts a JOIN visit_stamp_cards c ON c.id=a.card_id WHERE a.line_account_id=? AND c.is_current=1').bind(x.a).all<{card_id:string}>()).results;
  const places=await stampPlacesAt(x.db,x.a),data:VisitStampLiffCardItem[]=[];for(const r of rows){const card=await stampCard(x.db,r.card_id,x.tenantId);
    if(await replacedByGroupCard(x.db,card,x.a)&&!await hasLeftoverRewards(x.db,card.id,x.friendId,x.a))continue;
    if(card.active&&!await stampCardLocked(x.db,card.id,x.friendId,x.a)&&!await stampTierPassed(x.db,card.id,x.friendId)){
      if(!await stampClientCompatible(x.db,card.id,x.friendId,x.a,contract))continue;
      const wallet=await stampWallet(x.db,r.card_id,x.friendId,x.a,undefined,true);
      if(data.some(item=>item.wallet.cardId===wallet.cardId))continue;
      const edition=!wallet.editionId||wallet.editionId===card.id?card:await rawStampCard(x.db,wallet.editionId);
      const viewed=await readStampCardState(x.db,edition,true);
      data.push(await places.seen({card:await stampCardViewAt(x.db,viewed.card,x.a),wallet,...(milestone?{latestRule:viewed.latestRule}:{})}));
    }
  }
  return c.json({success:true,data,awardNotificationEnabled:(await stampNotifySettings(x.db,x.a)).enabled});
});
visitStamps.get('/api/liff/visit-stamps/cards/:id',async c=>{
  const contract=c.req.header('X-Visit-Stamp-Contract'),milestone=contract===STAMP_MILESTONE_CONTRACT;
  const x=await customer(c),card=await stampCard(x.db,c.req.param('id'),x.tenantId);
  await requireStampClient(x.db,card.id,x.friendId,x.a,contract);
  const wallet=await stampWallet(x.db,card.id,x.friendId,x.a,undefined,true);
  const edition=!wallet.editionId||wallet.editionId===card.id?card:await rawStampCard(x.db,wallet.editionId);
  const viewed=await readStampCardState(x.db,edition,true);
  return c.json({success:true,awardNotificationEnabled:(await stampNotifySettings(x.db,x.a)).enabled,data:await (await stampPlacesAt(x.db,x.a)).seen({card:await stampCardViewAt(x.db,viewed.card,x.a),wallet,entries:await stampEntries(x.db,card.id,x.friendId,x.a,wallet.friendId),...(milestone?{latestRule:viewed.latestRule}:{})})});
});
visitStamps.post('/api/liff/visit-stamps/cards/:id/rewards',inputJsonBoundary(), async c=>{
  const x=await customer(c),b=await body(c);await stampCard(x.db,c.req.param('id'),x.tenantId);
  await requireStampClient(x.db,c.req.param('id'),x.friendId,x.a,c.req.header('X-Visit-Stamp-Contract'));
  return c.json({success:true,data:await offerStampReward(x.db,c.req.param('id'),x.friendId,x.a,stampId(b.rewardId),stampId(b.requestId),typeof b.issuedCardId==='string'?b.issuedCardId:undefined)},201);
});
visitStamps.post('/api/liff/visit-stamps/redemptions/:id/use',inputJsonBoundary(), async c=>{
  const x=await customer(c),b=await body(c);
  const selected=await x.db.prepare('SELECT card_id FROM visit_stamp_redemptions WHERE id=?').bind(c.req.param('id')).first<{card_id:string}>();
  if(selected)await requireStampClient(x.db,selected.card_id,x.friendId,x.a,c.req.header('X-Visit-Stamp-Contract'));
  return c.json({success:true,data:await useStampReward(x.db,c.req.param('id'),x.friendId,x.a,null,b.pin as string)});
});
// A24：紙のカードは店で手入力だけ。お客さまからの写真の申請は受け付けない（今までの申請の確認は管理画面に残す）。
const PAPER_CLOSED='紙のカードは、お店で店員にお見せください';
visitStamps.post('/api/liff/visit-stamps/cards/:id/paper-requests',async c=>{
  await customer(c);throw new StampError(PAPER_CLOSED,409);
});

visitStamps.get('/api/visit-stamps/entries',async c=>{
 const a=await account(c,c.req.query('accountId')),db=dbFor(c.env),from=c.req.query('from'),to=c.req.query('to'),friend=c.req.query('friendId'),kind=c.req.query('kind');
 const { page, limit: pageSize } = parseOffsetPaging({ limit: c.req.query('pageSize'), page: c.req.query('page') }, { defaultLimit: 50, limitPolicy: {}, pagePolicy: {} });
 if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>200||!Number.isSafeInteger((page-1)*pageSize)||(from&&!Number.isFinite(Date.parse(from)))||(to&&!Number.isFinite(Date.parse(to)))||(from&&to&&Date.parse(from)>=Date.parse(to))
 ||(kind&&!['visit','manual','paper','redeem','reverse','expire','restore'].includes(kind)))throw new StampError('期間・種類・ページを確認してください');
 if(friend)stampId(friend);
 // 共有カードでも実際に押した店舗だけの記録。友だちの検索は共通会員の代表IDも含む。
 const where=`e.line_account_id=? AND (? IS NULL OR julianday(e.created_at)>=julianday(?)) AND (? IS NULL OR julianday(e.created_at)<julianday(?))
 AND (? IS NULL OR e.friend_id=? OR EXISTS(SELECT 1 FROM friends x JOIN friends y ON x.user_id=y.user_id WHERE x.id=e.friend_id AND y.id=? AND y.line_account_id=?)) AND (? IS NULL OR e.kind=?) AND NOT(e.delta=0 AND (e.idempotency_key='@receipt-bonus' OR e.idempotency_key LIKE '@receipt-bonus:%')) ${from||to||kind||friend?'':"AND NOT(e.kind='reverse' AND EXISTS(SELECT 1 FROM visit_stamp_entries o WHERE o.id=e.original_id AND o.line_account_id=e.line_account_id))"}`;
 const args=[a,from??null,from??null,to??null,to??null,friend??null,friend??null,friend??null,a,kind??null,kind??null];
 const total=await db.prepare(`SELECT COUNT(*) AS n FROM visit_stamp_entries e WHERE ${where}`).bind(...args).first<{n:number}>();
 const rows=(await db.prepare(`SELECT e.id,e.card_id AS cardId,e.friend_id AS friendId,e.line_account_id AS accountId,e.kind,e.delta,e.actor_id AS actorId,e.reason,e.created_at AS createdAt,e.original_id AS originalId FROM visit_stamp_entries e WHERE ${where} ORDER BY e.created_at DESC,e.id DESC LIMIT ? OFFSET ?`).bind(...args,pageSize,(page-1)*pageSize).all<VisitStampEntry>()).results;
 // 取消は元の記録と同じページに添える。件数とページ境界は表示する元の行で数える。
 if(!from&&!to&&!kind&&!friend&&rows.length){
  const ids=sqlIdSet(rows.filter(row=>row.kind!=='reverse').map(row=>row.id));
  const inverses=(await db.prepare(`SELECT e.id,e.card_id AS cardId,e.friend_id AS friendId,e.line_account_id AS accountId,e.kind,e.delta,e.actor_id AS actorId,e.reason,e.created_at AS createdAt,e.original_id AS originalId FROM visit_stamp_entries e WHERE e.line_account_id=? AND e.kind='reverse' AND e.original_id IN (${ids.sql})`).bind(a,...ids.binds).all<VisitStampEntry>()).results;
  rows.push(...inverses);
 }
 // 旧特典の返却分の印は、案Aを扱える画面にだけ返す。
 const items=c.req.header('X-Visit-Stamp-Contract')===STAMP_MILESTONE_CONTRACT?await withLegacyRefunds(db,a,rows):rows;
 return c.json({success:true,data:buildOffsetListResponse({ items,total:total!.n,page,pageSize, paging: { limit: pageSize, offset: (page - 1) * pageSize }, sort: [{ field: 'created_at', direction: 'desc' }, { field: 'id', direction: 'desc' }] })});
});
visitStamps.get('/api/liff/visit-stamps/cards/:id/paper-requests',async c=>{
 const x=await customer(c),card=c.req.param('id');await stampCard(x.db,card,x.tenantId);await stampWallet(x.db,card,x.friendId,x.a,undefined,true);
 // 同じ統合会員でも写真と申請はアップロードした店舗・本人のものだけ公開する。
 const rows=(await x.db.prepare(`SELECT p.id,p.card_id AS cardId,p.photo_url AS photoUrl,p.stamps,p.status,p.reason,p.created_at AS createdAt,p.reviewed_at AS reviewedAt FROM visit_stamp_paper_requests p
 WHERE p.card_id=? AND p.line_account_id=? AND (p.submitted_friend_id=? OR (p.submitted_friend_id IS NULL AND p.friend_id=?)) ORDER BY p.created_at DESC,p.id LIMIT 200`).bind(card,x.a,x.friendId,x.friendId).all()).results;
 return c.json({success:true,data:rows,awardNotificationEnabled:(await stampNotifySettings(x.db,x.a)).enabled});
});
visitStamps.post('/api/liff/visit-stamps/cards/:id/paper-photos',async c=>{
  await customer(c);throw new StampError(PAPER_CLOSED,409);
});
visitStamps.get('/api/liff/visit-stamps/paper-photos/:id',async c=>{
 const x=await customer(c),r=await x.db.prepare('SELECT object_key,content_type FROM visit_stamp_paper_photos WHERE id=? AND friend_id=? AND line_account_id=?').bind(c.req.param('id'),x.friendId,x.a).first<{object_key:string;content_type:string}>();
 if(!r)throw new StampError('写真が見つかりません',404);const object=await c.env.IMAGES.get(r.object_key);if(!object)throw new StampError('写真が見つかりません',404);
 return new Response(object.body,{headers:{'Content-Type':r.content_type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
});
visitStamps.get('/api/visit-stamps/paper-photos/:id',async c=>{
 const db=dbFor(c.env),r=await db.prepare('SELECT line_account_id,object_key,content_type FROM visit_stamp_paper_photos WHERE id=?').bind(c.req.param('id')).first<{line_account_id:string;object_key:string;content_type:string}>();
 if(!r)throw new StampError('写真が見つかりません',404);await account(c,r.line_account_id);const object=await c.env.IMAGES.get(r.object_key);if(!object)throw new StampError('写真が見つかりません',404);
 return new Response(object.body,{headers:{'Content-Type':r.content_type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
});

visitStamps.get('/api/liff/visit-stamps/cards/:id/issues',async c=>{
 const x=await customer(c),page=await stampIssueHistory(x.db,c.req.param('id'),x.friendId,x.a,c.req.query('cursor'));
 return c.json({success:true,data:{...page,items:await (await stampPlacesAt(x.db,x.a)).issues(page.items)}});
});
visitStamps.get('/api/visit-stamps/cards/:id/issues',async c=>{
 const a=await account(c,c.req.query('accountId')),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));
 const friend=stampId(c.req.query('friendId'));await stampFriend(db,c.req.param('id'),friend,a);
 return c.json({success:true,data:await stampIssueHistory(db,c.req.param('id'),friend,a,c.req.query('cursor'))});
});
visitStamps.get('/api/visit-stamps/leftover-rewards',async c=>{
 const a=await account(c,c.req.query('accountId'));
 return c.json({success:true,data:await leftoverStampCards(dbFor(c.env),tenant(c),stampId(c.req.query('friendId')),a)});
});
visitStamps.get('/api/liff/visit-stamps/cards/:id/operations/:operationId',async c=>{
 const x=await customer(c);return c.json({success:true,data:await stampOwnedOperation(x.db,c.req.param('id'),x.friendId,x.a,c.req.param('operationId'))});
});
visitStamps.post('/api/liff/visit-stamps/cards/:id/operations/:operationId/resume',async c=>{
 const x=await customer(c);await requireStampClient(x.db,c.req.param('id'),x.friendId,x.a,c.req.header('X-Visit-Stamp-Contract'));
 return c.json({success:true,data:await stampOwnedOperation(x.db,c.req.param('id'),x.friendId,x.a,c.req.param('operationId'),true)});
});
visitStamps.get('/api/visit-stamps/cards/:id/operations/:operationId',async c=>{
 const a=await account(c,c.req.query('accountId')),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));
 return c.json({success:true,data:await stampOwnedOperation(db,c.req.param('id'),stampId(c.req.query('friendId')),a,c.req.param('operationId'))});
});
visitStamps.post('/api/visit-stamps/cards/:id/operations/:operationId/resume',inputJsonBoundary(),async c=>{
 const b=await body(c),a=await account(c,b.accountId),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));const friend=stampId(b.friendId);
 const opCheck=await requireStoreDeviceOperatorForLineAccountIfDevice(c,a);
 if(!opCheck.ok)return opCheck.response;
 await requireStampClient(db,c.req.param('id'),friend,a,c.req.header('X-Visit-Stamp-Contract'));
 return c.json({success:true,data:await stampOwnedOperation(db,c.req.param('id'),friend,a,c.req.param('operationId'),true)});
});
visitStamps.get('/api/visit-stamps/cards/:id/entries/:entryId/allocations',async c=>{
 const a=await account(c,c.req.query('accountId')),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));
 return c.json({success:true,data:await stampEntryAllocations(db,c.req.param('id'),stampId(c.req.query('friendId')),a,c.req.param('entryId'),c.req.query('cursor'))});
});

visitStamps.post('/api/visit-stamps/cards/:id/legacy-corrections',requireRole('owner','admin'),inputJsonBoundary(),async c=>{
 const b=await body(c),a=await account(c,b.accountId),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));const friend=stampId(b.friendId);
 await requireStampClient(db,c.req.param('id'),friend,a,c.req.header('X-Visit-Stamp-Contract'));
 return c.json({success:true,data:await transferLegacyStampCorrection(db,{cardId:c.req.param('id'),friendId:friend,accountId:a,refundEntryId:stampId(b.refundEntryId),count:b.count as number,reason:b.reason as string,actorId:c.get('staff')!.id})});
});

visitStamps.post('/api/visit-stamps/cards/:id/legacy-corrections/use',requireRole('owner','admin','staff'),inputJsonBoundary(),async c=>{
 const b=await body(c),a=await account(c,b.accountId),db=dbFor(c.env);await stampCard(db,c.req.param('id'),tenant(c));const friend=stampId(b.friendId);
 await requireStampClient(db,c.req.param('id'),friend,a,c.req.header('X-Visit-Stamp-Contract'));
 return c.json({success:true,data:await useLegacyStampCorrection(db,{cardId:c.req.param('id'),friendId:friend,accountId:a,rewardId:stampId(b.rewardId),requestId:stampId(b.requestId),reason:b.reason as string,pin:b.pin as string,actorId:c.get('staff')!.id})});
});
