import { Hono } from 'hono';
import { recordPlatformAudit } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { requirePlatformAdmin, requirePlatformAdminWrite } from '../middleware/platform-admin.js';
import { sensitiveStepUpSatisfied, stepUpRequiredResponse } from '../lib/step-up.js';
import { dailyRetentionCounts, unattributedEmailSummary, listUnattributedEmails,
  reviewUnattributedEmail, unattributedEmail, unattributedEmailContent } from '../features/daily-retention/index.js';

export const dailyRetention = new Hono<Env>();
dailyRetention.use('/api/ops/retention/*', requirePlatformAdmin());
dailyRetention.use('/api/ops/retention/*', async (c,next) => { c.header('Cache-Control','no-store'); await next(); });

dailyRetention.get('/api/ops/retention/counts', requirePlatformAdminWrite(), async c => {
  // 監査を保存できなければ集計結果も返さない。
  const staff=c.get('staff');
  await recordPlatformAudit(c.env.DB,{staffId:staff.id,staffName:staff.name,action:'retention.counts.view',visibleToTenant:false});
  return c.json({success:true,data:await dailyRetentionCounts(c.env.DB)});
});
dailyRetention.get('/api/ops/retention/unattributed/summary', requirePlatformAdminWrite(), async c => {
  const staff=c.get('staff');
  await recordPlatformAudit(c.env.DB,{staffId:staff.id,staffName:staff.name,action:'retention.counts.view',visibleToTenant:false});
  return c.json({success:true,data:await unattributedEmailSummary(c.env.DB)});
});
dailyRetention.get('/api/ops/retention/unattributed', async c => {
  const limit=Number(c.req.query('limit') ?? 50),offset=Number(c.req.query('offset') ?? 0);
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0)
    return c.json({success:false,error:'件数と開始位置が正しくありません'},400);
  return c.json({success:true,data:await listUnattributedEmails(c.env.DB,limit,offset)});
});
dailyRetention.post('/api/ops/retention/unattributed/:id/review',requirePlatformAdminWrite(),async c => {
  const staff=c.get('staff'),id=c.req.param('id');
  await recordPlatformAudit(c.env.DB,{staffId:staff.id,staffName:staff.name,action:'retention.email.review',detail:{emailId:id},visibleToTenant:false});
  if(!await reviewUnattributedEmail(c.env.DB,id,staff.id)) return c.json({success:false,error:'メールが見つかりません'},404);
  return c.json({success:true});
});
dailyRetention.get('/api/ops/retention/unattributed/:id/headers',requirePlatformAdminWrite(),async c => {
  if(!await sensitiveStepUpSatisfied(c,'privacy.retention')) return stepUpRequiredResponse(c,'メールを見る前に、もう一度本人確認してください');
  const id=c.req.param('id'),row=await unattributedEmail(c.env.DB,id);
  if(!row)return c.json({success:false,error:'メールが見つかりません'},404);
  const staff=c.get('staff');
  await recordPlatformAudit(c.env.DB,{staffId:staff.id,staffName:staff.name,action:'retention.email.view',detail:{emailId:id},visibleToTenant:false});
  const gone=()=>c.json({success:false,code:'RAW_EMAIL_GONE',reason:'raw_gone',error:'原文は消えています'},410);
  if(!row.r2_key)return gone();
  const content=await unattributedEmailContent(c.env,row.r2_key);
  if(content.kind==='gone')return gone();
  if(content.kind==='unreadable')return c.json({success:false,code:'RAW_EMAIL_UNREADABLE',reason:'unreadable',error:'原文を読めませんでした'},422);
  const {kind,...data}=content;
  return c.json({success:true,data});
});
