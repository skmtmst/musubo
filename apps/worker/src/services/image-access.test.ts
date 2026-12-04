import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { privateImageResponseMiddleware, privateImageSignatureValid, signPrivateImageUrl } from './image-access.js';
import { images } from '../routes/images.js';
import { createTestD1, insertFriend } from '../test-utils/d1-sqlite.js';
import { insertPhotoExternalEvidence, photoEvidenceBucket } from '../test-utils/photo-external-evidence.js';
import { seedCleanPhotoScans } from '../test-utils/photo-scans.js';

const { scope, identity } = vi.hoisted(() => ({ scope: vi.fn(), identity: vi.fn() }));
vi.mock('./account-access.js', () => ({ getVisibleLineAccountScope: scope }));
vi.mock('./liff-auth.js', () => ({ verifyCallerLineIdentity: identity }));
const origin = 'https://synthetic.invalid';
const image = `${origin}/images/nen-pet-profiles/synthetic-friend/pet.jpg`;
const secret = 'synthetic-signing-key';

describe('S11 private image capabilities', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-13T09:00:00Z')); scope.mockResolvedValue({ ids: ['own-account'] }); identity.mockResolvedValue(null); });
  afterEach(() => vi.useRealTimers());

  it('binds the signature to the key and expiry and expires in five minutes', async () => {
    const signed = new URL(await signPrivateImageUrl(new URL(image), secret));
    expect(await privateImageSignatureValid(signed, secret)).toBe(true);
    const changedKey = new URL(signed); changedKey.pathname = changedKey.pathname.replace('pet.jpg', 'other.jpg');
    expect(await privateImageSignatureValid(changedKey, secret)).toBe(false);
    const changedExpiry = new URL(signed); changedExpiry.searchParams.set('expires', String(Number(signed.searchParams.get('expires')) + 1));
    expect(await privateImageSignatureValid(changedExpiry, secret)).toBe(false);
    expect(await privateImageSignatureValid(signed, 'different-key')).toBe(false);
    vi.advanceTimersByTime(300_000);
    expect(await privateImageSignatureValid(signed, secret)).toBe(false);
  });

  it.each([new URL(image), new URL(`${image}?expires=1&signature=invalid`)])('rejects missing or malformed capabilities', async url => {
    expect(await privateImageSignatureValid(url, secret)).toBe(false);
  });

  function response(staff: boolean, account = 'own-account', source = image, exists = true, path = '/api/nen-members/friends/synthetic-friend', field = 'photoUrl', photoView = false, aliases = '') {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      if (staff) c.set('staff', { id: 'synthetic-staff', name: 'Synthetic', role: 'staff', readOnly: false, tenantId: 'synthetic-tenant', permissionKeys: photoView ? ['photo.submission.view'] : [] });
      await next();
    });
    app.use('*', privateImageResponseMiddleware);
    app.get(path, c => c.json({ data: [{ [field]: source }] }));
    return app.request(path, {}, { API_KEY: secret, WORKER_PUBLIC_URL: origin, WORKER_ALIAS_URLS: aliases,
      IMAGES: { head: async () => exists ? { customMetadata: { friendId: 'synthetic-friend' } } : null },
      DB: { prepare: () => ({ bind: () => ({ first: async () => ({ line_account_id: account, line_user_id: 'own-user' }) }) }) },
    } as unknown as Env['Bindings']);
  }

  async function urlOf(res: Response) { return (await res.json() as { data: { photoUrl: string }[] }).data[0].photoUrl; }

  it('issues a fresh uncached URL for an authorized staff member', async () => {
    const res = await response(true);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(await privateImageSignatureValid(new URL(await urlOf(res)), secret)).toBe(true);
  });
  it('cannot issue a URL for a different account or a deleted object', async () => {
    expect(await urlOf(await response(true, 'foreign-account'))).toBe(image);
    expect(await urlOf(await response(true, 'own-account', image, false))).toBe(image);
  });
  it('requires a verified LIFF identity matching both friend and account', async () => {
    expect(await urlOf(await response(false))).toBe(image);
    identity.mockResolvedValue({ lineAccountId: 'foreign-account', lineUserId: 'own-user' });
    expect(await urlOf(await response(false))).toBe(image);
    identity.mockResolvedValue({ lineAccountId: 'own-account', lineUserId: 'other-user' });
    expect(await urlOf(await response(false))).toBe(image);
    identity.mockResolvedValue({ lineAccountId: 'own-account', lineUserId: 'own-user' });
    expect(await privateImageSignatureValid(new URL(await urlOf(await response(false))), secret)).toBe(true);
  });
  it('never signs another origin or public layout images', async () => {
    for (const source of [image.replace(origin, 'https://other.invalid'), `${origin}/images/media/layout.png`]) {
      expect(await urlOf(await response(true, 'own-account', source))).toBe(source);
    }
  });
  it('signs configured HTTPS aliases and serves the authorized image', async () => {
    const alias = 'https://alias.invalid';
    const source = image.replace(origin, alias);
    const signed = await urlOf(await response(true, 'own-account', source, true, undefined, undefined, false, `${alias},http://insecure.invalid,https://user:pass@credentials.invalid`));
    expect(new URL(signed).origin).toBe(alias);
    expect(await privateImageSignatureValid(new URL(signed), secret)).toBe(true);
    const result = await images.request(signed, {}, {
      API_KEY: secret,
      DB: { prepare: () => ({ bind: () => ({ all: async () => ({results:[]}) }) }) },
      IMAGES: { get: async () => ({ body: 'image bytes', httpEtag: '"fixture"', httpMetadata: { contentType: 'image/jpeg' } }) },
    } as unknown as Env['Bindings']);
    expect(result.status).toBe(200);
    expect(await result.text()).toBe('image bytes');
    for (const host of ['https://other.invalid', 'https://alias.invalid.evil.invalid', 'http://insecure.invalid', 'https://credentials.invalid']) {
      const foreign = image.replace(origin, host);
      expect(await urlOf(await response(true, 'own-account', foreign, true, undefined, undefined, false, `${alias},http://insecure.invalid,https://user:pass@credentials.invalid`))).toBe(foreign);
    }
    expect(await urlOf(await response(true, 'foreign-account', source, true, undefined, undefined, false, alias))).toBe(source);
  });
  it('S11 cannot mint a capability through an unrelated self/profile response', async () => {
    expect(await urlOf(await response(true, 'own-account', image, true, '/api/staff/me'))).toBe(image);
    const result=await response(true,'own-account',image,true,undefined,'name');
    expect((await result.json() as {data:{name:string}[]}).data[0].name).toBe(image);
  });
  it('limits pet image capabilities to the pet and health lists', async () => {
    for (const path of ['/api/nen/pets', '/api/nen/health']) {
      expect(await privateImageSignatureValid(new URL(await urlOf(await response(true, 'own-account', image, true, path))), secret)).toBe(true);
      expect(await urlOf(await response(true, 'foreign-account', image, true, path))).toBe(image);
      expect(await urlOf(await response(true, 'own-account', image, false, path))).toBe(image);
    }
    expect(await urlOf(await response(true, 'own-account', image, true, '/api/nen/pets/other'))).toBe(image);
    const review = image.replace('nen-pet-profiles', 'nen-photo-review');
    expect(await urlOf(await response(true, 'own-account', review, true, '/api/nen/pets', 'photoUrl', true))).toBe(review);
  });
  it('S11 cannot mint a review-image capability through a forms response', async () => {
    const review=image.replace('nen-pet-profiles','nen-photo-review');
    expect(await urlOf(await response(true,'own-account',review,true,'/api/forms/synthetic-form/submissions'))).toBe(review);
  });
  it('S11 requires photo-view permission and external clean evidence for review images in the friend overview', async () => {
    const testDb = createTestD1();
    try {
      testDb.raw.exec(`
        INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('own-account','c','A','t','s');
        INSERT INTO nen_pet_profiles(id,friend_id,name,animal_type,created_at,updated_at) VALUES('pet-1','synthetic-friend','pet','dog','2026','2026');
      `);
      insertFriend(testDb.raw, 'synthetic-friend', { line_account_id: 'own-account', line_user_id: 'own-user' });
      const reviewKey = 'nen-photo-review/synthetic-friend/pet.jpg';
      const reviewUrl = `${origin}/images/${reviewKey}`;
      testDb.raw.prepare(`
        INSERT INTO nen_photo_submissions
          (id,friend_id,pet_id,line_account_id,r2_key,image_url,review_image_url,public_image_url,content_type,status,created_at,updated_at)
        VALUES ('p1','synthetic-friend','pet-1','own-account','nen-photo-originals/synthetic-friend/pet.jpg',?,?,?,'image/jpeg','pending','2026','2026')
      `).run(reviewUrl, reviewUrl, `${origin}/images/nen-photo-public/synthetic-friend/pet.jpg`);
      seedCleanPhotoScans(testDb.raw);
      insertPhotoExternalEvidence(testDb.raw, 'p1', 'own-account', 'fixture-clean:p1');

      const baseBucket = photoEvidenceBucket(testDb.raw);
      let tamperedKey: string | null = null;
      const runReq = (photoView: boolean) => {
        const app = new Hono<Env>();
        app.use('*', async (c, next) => {
          c.set('staff', {
            id: 'synthetic-staff', name: 'Synthetic', role: 'staff', readOnly: false,
            tenantId: 'synthetic-tenant', permissionKeys: photoView ? ['photo.submission.view'] : [],
          });
          await next();
        });
        app.use('*', privateImageResponseMiddleware);
        app.get('/api/nen-members/friends/synthetic-friend', c => c.json({ data: [{ photoUrl: reviewUrl }] }));
        return app.request('/api/nen-members/friends/synthetic-friend', {}, {
          API_KEY: secret, WORKER_PUBLIC_URL: origin,
          IMAGES: {
            head: async (key: string) => {
              const obj = await baseBucket.head(key);
              if (!obj) return null;
              return { ...obj, etag: key === tamperedKey ? 'tampered' : obj.etag, customMetadata: { friendId: 'synthetic-friend' } };
            },
          },
          DB: testDb.db,
        } as unknown as Env['Bindings']);
      };

      // 権限なしでは署名されない。
      expect(await urlOf(await runReq(false))).toBe(reviewUrl);
      // 権限あり＋外部clean＋3キーのETag一致で署名される。
      const granted = await urlOf(await runReq(true));
      expect(await privateImageSignatureValid(new URL(granted), secret)).toBe(true);
      // R2のoriginal/review/publicのどれかが差し替わると署名されない。
      for (const k of ['nen-photo-originals/synthetic-friend/pet.jpg', reviewKey, 'nen-photo-public/synthetic-friend/pet.jpg']) {
        tamperedKey = k;
        expect(await urlOf(await runReq(true))).toBe(reviewUrl);
      }
      tamperedKey = null;
      // 再確認待ちでは署名されない。
      testDb.raw.exec("INSERT INTO photo_safety_rechecks(photo_id,line_account_id,status,updated_at) VALUES('p1','own-account','pending','2026')");
      expect(await urlOf(await runReq(true))).toBe(reviewUrl);
      // 外部clean欠落（内蔵cleanのみ）でも署名されない。
      testDb.raw.exec("DELETE FROM photo_safety_rechecks; DELETE FROM photo_safety_recheck_events WHERE action='external_clean_v1'");
      expect(await urlOf(await runReq(true))).toBe(reviewUrl);
    } finally {
      testDb.raw.close();
    }
  });
  it('S11 signs legacy file answers while leaving the respondent name unchanged', async () => {
    const file=`${origin}/images/form-uploads/synthetic-form/synthetic-friend/photo.jpg`;
    const app=new Hono<Env>();
    app.use('*',async(c,next)=>{c.set('staff',{id:'synthetic-staff',name:'Synthetic',role:'admin',readOnly:false});await next();});
    app.use('*',privateImageResponseMiddleware);
    app.get('/api/forms/synthetic-form/submissions',c=>c.json({success:true,data:[{formId:'synthetic-form',friendId:'synthetic-friend',friendName:file,data:{uploaded_photo:[file]}}]}));
    const res=await app.request('/api/forms/synthetic-form/submissions',{}, {API_KEY:secret,WORKER_PUBLIC_URL:origin,
      IMAGES:{head:async()=>({customMetadata:{friendId:'synthetic-friend'}})},
      DB:{prepare:()=>({bind:()=>({first:async()=>({line_account_id:'own-account',line_user_id:'own-user'})})})},
    } as unknown as Env['Bindings']);
    const row=(await res.json() as {data:{friendName:string;data:{uploaded_photo:string[]}}[]}).data[0];
    expect(row.friendName).toBe(file);
    expect(await privateImageSignatureValid(new URL(row.data.uploaded_photo[0]),secret)).toBe(true);
  });
});
