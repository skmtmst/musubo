import { getStaffById } from '@line-crm/db';
import { requireHqTemplateAuthority } from '../services/hq-templates/contract.js';
import { INTERPOLATION_SURFACE_PERMISSIONS } from '../middleware/interpolation-permissions.js';
import { Hono } from 'hono';
import { parseHqInterpolationMappings, INTERPOLATION_SURFACES, type InterpolationSurface, type InterpolationMedia } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { hasStaffPermission } from '../middleware/role-guard.js';
import { StampError } from '../services/visit-stamps.js';
import { interpolationCandidates, validateHqInterpolationMappings } from '../features/interpolation/index.js';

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
  const hq=surface!.startsWith('hq_');
  if(hq) {
    const member=await getStaffById(c.env.DB,staff.id);
    if(!member || !member.is_active || member.tenant_id!==staff.tenantId || requireHqTemplateAuthority({tenantId:staff.tenantId,actorId:staff.id,role:member.role,hqRole:staff.hqRole,readOnly:staff.hqRole==='viewer',accountScoped:member.account_scope==='accounts'}).kind!=='AUTHORIZED')return c.json({success:false,error:'統括全体の閲覧権限が必要です'},403);
  }
  if (!hq && targets.some(id=>id!==accountId)) return c.json({success:false,error:'配る先ごとの項目の対応付けが必要です',code:'INTERPOLATION_MAPPING_REQUIRED'},409);
  let mappings;
  try {const raw=c.req.query('interpolationMappings');if(raw&&raw.length>64000)throw new Error();mappings=parseHqInterpolationMappings(raw?JSON.parse(raw):undefined);}catch{return c.json({success:false,error:'差し込みの対応を確認してください'},400);}
  try {if(hq&&mappings.length)await validateHqInterpolationMappings(c.env.DB,staff.tenantId,mappings);}catch(error){if(error instanceof StampError)return c.json({success:false,error:error.message},422);throw error;}
  const data = await interpolationCandidates(c.env.DB,{accountId,surface:surface as InterpolationSurface,media:media as InterpolationMedia,targetAccountIds:targets,interpolationMappings:mappings},{
    tenantId:staff.tenantId??'',fields:hasStaffPermission(c,'/tags'),forms:hasStaffPermission(c,'/form-submissions'),commonVars:hasStaffPermission(c,'/contents/vars'),
  });
  return c.json({success:true,data});
});
export default interpolation;
