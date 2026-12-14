import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import interpolation from './interpolation.js';
import { interpolationCandidates } from '../features/interpolation/index.js';
import { hasStaffPermission } from '../middleware/role-guard.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { validateHqInterpolationMappings } from '../features/interpolation/index.js';
import { getStaffById } from '@line-crm/db';
import { StampError } from '../services/visit-stamps.js';
vi.mock('@line-crm/db', async original => ({ ...await original<typeof import('@line-crm/db')>(), getStaffById: vi.fn() }));
vi.mock('../features/interpolation/index.js',()=>({interpolationCandidates:vi.fn(),validateHqInterpolationMappings:vi.fn()}));
vi.mock('../services/account-access.js',()=>({canAccessAllLineAccounts:vi.fn()}));
vi.mock('../middleware/role-guard.js',()=>({hasStaffPermission:vi.fn(()=>true)}));
function app(auth=true) {
  const h=new Hono<Env>();
  if(auth) h.use('*',async(c,next)=>{c.set('staff',{id:'staff-a',tenantId:'tenant-a',role:'admin'} as Env['Variables']['staff']);await next();});
  h.route('/',interpolation);return h;
}
const url='/api/interpolation/candidates?accountId=account-a&surface=chat&media=line';
beforeEach(()=>{vi.mocked(hasStaffPermission).mockReturnValue(true);vi.mocked(canAccessAllLineAccounts).mockResolvedValue(true);vi.mocked(interpolationCandidates).mockResolvedValue({accountId:'account-a',surface:'chat',media:'line',targetAccountIds:['account-a'],candidates:[],capabilities:{dateOffset:true,daysUntil:true}});});
describe('候補APIは定義の取得だけを認証・所属で守る',()=>{
  it('統括の他tenant対応は候補を返す前に422で拒否する',async()=>{
    vi.mocked(getStaffById).mockResolvedValue({id:'staff-a',tenant_id:'tenant-a',is_active:1,role:'owner',account_scope:'all'} as Awaited<ReturnType<typeof getStaffById>>);
    vi.mocked(validateHqInterpolationMappings).mockRejectedValueOnce(new StampError('差し込みの所属を確認してください',422));
    const mapping=[{kind:'common_var',sourceAccountId:'foreign',sourceDefinitionId:'id',sourceRevision:1,sourceKey:'key',targets:[]}];
    const res=await app().request(`${url.replace('surface=chat','surface=hq_broadcast')}&interpolationMappings=${encodeURIComponent(JSON.stringify(mapping))}`,{}, {DB:{}});
    expect(res.status).toBe(422);expect(interpolationCandidates).not.toHaveBeenCalled();
  });
  it('未認証では401',async()=>{expect((await app(false).request(url,{}, {DB:{}})).status).toBe(401);expect(interpolationCandidates).not.toHaveBeenCalled();});
  it.each(['surface=unknown&media=line','surface=chat&media=unknown','surface=chat'])('不正な文脈は400: %s',async query=>{expect((await app().request(`/api/interpolation/candidates?accountId=account-a&${query}`,{}, {DB:{}})).status).toBe(400);});
  it('別店の要求では定義を読まない',async()=>{vi.mocked(canAccessAllLineAccounts).mockResolvedValue(false);expect((await app().request(url,{}, {DB:{}})).status).toBe(404);expect(interpolationCandidates).not.toHaveBeenCalled();});
  it('入力欄自身の権限がなければ他の画面の権限で読めない',async()=>{
    vi.mocked(hasStaffPermission).mockReturnValue(false);
    expect((await app().request(url,{}, {DB:{}})).status).toBe(403);
    expect(interpolationCandidates).not.toHaveBeenCalled();
  });
  it('配布先も全件認可し、対応未接続は409',async()=>{
    expect((await app().request(`${url}&targetAccountIds=account-a&targetAccountIds=account-b`,{}, {DB:{}})).status).toBe(409);
    expect(canAccessAllLineAccounts).toHaveBeenCalledWith({},expect.anything(),['account-a','account-b']);expect(interpolationCandidates).not.toHaveBeenCalled();
  });
  it('候補の応答は要求の店・媒体・入力欄を保持する',async()=>{
    const res=await app().request(url,{}, {DB:{}});expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({success:true,data:{accountId:'account-a',surface:'chat',media:'line'}});
    expect(interpolationCandidates).toHaveBeenCalledWith({},expect.objectContaining({accountId:'account-a',surface:'chat',media:'line'}),expect.objectContaining({tenantId:'tenant-a'}));
  });
});
