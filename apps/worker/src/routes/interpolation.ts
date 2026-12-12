import { INTERPOLATION_SURFACE_PERMISSIONS } from '../middleware/interpolation-permissions.js';
import { Hono } from 'hono';
import { INTERPOLATION_SURFACES, type InterpolationSurface, type InterpolationMedia } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { hasStaffPermission } from '../middleware/role-guard.js';
import { interpolationCandidates } from '../features/interpolation/index.js';

const interpolation = new Hono<Env>();
interpolation.get('/api/interpolation/candidates', async c => {
  const staff = c.get('staff');
  if (!staff) return c.json({success:false,error:'認証が必要です'},401);
  const accountId = c.req.query('accountId')?.trim();
  const surface = c.req.query('surface');
  const media = c.req.query('media');
  if (!accountId || !INTERPOLATION_SURFACES.includes(surface as InterpolationSurface) || !['line','email','instagram'].includes(media??'')) {
    return c.json({success:false,error:'店・入力欄・媒体を指定してください'},400);
  }
  if (!hasStaffPermission(c,INTERPOLATION_SURFACE_PERMISSIONS[surface as InterpolationSurface])) return c.json({success:false,error:'この入力欄を閲覧する権限がありません'},403);
  if (!staff.tenantId) return c.json({success:false,error:'所属を確認できません'},403);
  const targets = [...new Set(c.req.queries('targetAccountIds')??[accountId])];
  if (!targets.length || targets.length>100 || !await canAccessAllLineAccounts(c.env.DB,staff,[...new Set([accountId,...targets])])) return c.json({success:false,error:'Not found'},404);
  // 複数店の対応付けは統括の解決処理が接続されるまで開放しない。
  if (targets.some(id=>id!==accountId)) return c.json({success:false,error:'配る先ごとの項目の対応付けが必要です',code:'INTERPOLATION_MAPPING_REQUIRED'},409);
  const data = await interpolationCandidates(c.env.DB,{accountId,surface:surface as InterpolationSurface,media:media as InterpolationMedia,targetAccountIds:targets},{
    tenantId:staff.tenantId??'',fields:hasStaffPermission(c,'/tags'),forms:hasStaffPermission(c,'/form-submissions'),commonVars:hasStaffPermission(c,'/contents/vars'),
  });
  return c.json({success:true,data});
});
export default interpolation;
