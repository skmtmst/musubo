import { afterEach, describe, expect, test, vi } from 'vitest';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
import { inspectR2RuntimeStore, executeR2RuntimeStore, retryFailedOwnedImages, type R2RuntimeBinding } from './runtime-r2.js';
import { preflightDistribution } from './distribution.js';
import type { HqTemplateAdapterContext, HqTemplateAuthority } from './contract.js';
import { hqLiffActionLocator, liffActionFromUrl, type HqMessageCard, type LiffAction } from '@line-crm/shared';


const resources:ReturnType<typeof createTestD1>[]=[];
afterEach(()=>{for(const f of resources.splice(0))f.raw.close()});
const digest=async(v:string|Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',typeof v==='string'?new TextEncoder().encode(v):v)),n=>n.toString(16).padStart(2,'0')).join('');
const authority:HqTemplateAuthority={tenantId:'tenant',actorId:'owner',role:'owner',readOnly:false,accountScoped:false};
async function fixture(type:'template'|'rich_menu'='rich_menu') {
  const sql=createTestD1({foreignKeys:true});resources.push(sql);
  sql.raw.exec("INSERT INTO tenants(id,name) VALUES ('tenant','Tenant'),('other','Other')");
  for(const id of ['source','a','b','c','foreign'])sql.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id,liff_id) VALUES (?,?,?,'fixture','fixture',?,?)").run(id,id,id,id==='foreign'?'other':'tenant',`liff-${id}`);
  const bytes=new Uint8Array([1,2,3]),contentHash=await digest(bytes);
  const objects=new Map<string,{bytes:Uint8Array;etag:string;size:number;httpMetadata:{contentType:string};customMetadata?:Record<string,string>}>();
  for(const n of [1,2])objects.set(`hq-templates/tenant/image${n}`,{bytes,etag:`source-${n}`,size:3,httpMetadata:{contentType:'image/png'}});
  let putNo=0;
  const bucket={
    head:vi.fn(async(key:string)=>objects.get(key)??null),
    get:vi.fn(async(key:string,options?:R2GetOptions)=>{const o=objects.get(key);if(!o)return null;if((options?.onlyIf as R2Conditional)?.etagMatches!==o.etag)return o;return {...o,body:new ReadableStream<Uint8Array>({start(c){c.enqueue(o.bytes.slice());c.close()}}),arrayBuffer:async()=>o.bytes.slice().buffer}}),
    put:vi.fn(async(key:string,data:Uint8Array,options:R2PutOptions)=>{putNo++;if(objects.has(key))return null;const o={bytes:data.slice(),size:data.length,etag:`put-${putNo}`,httpMetadata:options.httpMetadata as {contentType:string},customMetadata:options.customMetadata};objects.set(key,o);return o}),
    delete:vi.fn(async(key:string)=>{objects.delete(key)}),
  };
  const rich={schemaVersion:1,richMenu:{id:'menu',name:'Menu',chatBarText:'Open',size:'large',defaultPageId:'p1',pages:[1,2].map(n=>({id:`p${n}`,name:`Page ${n}`,imageR2Key:`hq-templates/tenant/image${n}`,areas:[{id:`a${n}`,bounds:{x:0,y:0,width:100,height:100},actionType:'message',actionData:{text:'Hello'},intent:'text',label:'ご案内'}]}))}};
  const message={schemaVersion:1,template:{id:'source-template',name:'Message',category:'general',messageType:'image',messageContent:'hq-templates/tenant/image1',carouselActionsJson:null,carouselTapLimitMode:'none',carouselTapLimitText:null,questionJson:null,questionStatus:'draft'},media:[{id:'source-media',kind:'image',filename:'image.png',mimeType:'image/png',sizeBytes:3,width:null,height:null,durationMs:null,r2Key:'hq-templates/tenant/image1',publicUrl:null,versionId:'media-v1',versionNo:1,contentHash}]};
  sql.raw.exec("INSERT INTO templates(id,name,message_type,message_content,line_account_id) VALUES ('source-template','Source','text','fixture','source');INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES ('source-media','source','image','image.png','image/png',3,'media/source/original')");
  sql.raw.prepare("INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,content_hash,scan_status) VALUES ('media-v1','source-media',1,'media/source/original','image/png',3,?,'verified')").run(contentHash);
  const json=JSON.stringify(type==='template'?message:rich);
  sql.raw.prepare('INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES (?,?,?,?)').run('hq','tenant',type,'HQ');
  sql.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES ('v','tenant','hq',1,?,?)").run(json,await digest(json));
  const binding:R2RuntimeBinding={db:sql.db,bucket:bucket as unknown as R2Bucket,authority,templateId:'hq',templateVersionId:'v',publicBaseUrl:'https://example.invalid'};
  async function preflight(account='a',mode:'create'|'overwrite'|'alias'='create',runId='run'){
    const info=await inspectR2RuntimeStore(binding,account),id=runId==='run'?`preflight-${account}`:`preflight-${account}-${runId}`;
    sql.raw.prepare("INSERT INTO hq_template_preflights(id,tenant_id,template_id,template_version_id,target_account_id,distribution_mode,idempotency_fingerprint,snapshot_token,status,created_by,expires_at) VALUES (?,'tenant','hq','v',?,?,?,?,'ready','owner','2099-01-01T00:00:00Z')").run(id,account,mode,runId,info.snapshotToken);
    const resolutions=info.items.map(item=>({sourceId:item.sourceId,itemKind:item.itemKind,mode:(info.type==='rich_menu'&&item.itemKind!=='rich_menu'?item.allowedModes[0]:item.duplicate?mode:'create') as 'create'|'overwrite'|'alias',targetId:item.targetId??undefined,expectedRevision:item.expectedRevision??undefined}));
    for(const item of resolutions)sql.raw.prepare("INSERT INTO hq_template_preflight_resolutions(preflight_id,tenant_id,template_id,template_version_id,target_account_id,idempotency_fingerprint,snapshot_token,source_id,item_kind,resolution_mode,target_id,expected_revision) VALUES (?,'tenant','hq','v',?,?,?,?,?,?,?,?)").run(id,account,runId,info.snapshotToken,item.sourceId,item.itemKind,item.mode,item.targetId??null,item.expectedRevision??null);
    const context:HqTemplateAdapterContext={tenantId:'tenant',targetAccountId:account,preflightId:id,idempotencyFingerprint:runId,snapshotToken:info.snapshotToken,mode,resolutions};return context;
  }
  const execute=(context:HqTemplateAdapterContext,db=sql.db)=>executeR2RuntimeStore({...binding,db,runId:context.idempotencyFingerprint,context});
  return {...sql,binding,bucket,objects,preflight,execute,rich,message};
}

const tapChoices: { action: HqMessageCard['buttons'][number]['action']; value: string; spec?: LiffAction }[] = [
  { action: 'url', value: 'https://example.com' }, { action: 'message', value: '予約したい' },
  { action: 'booking', value: '', spec: { kind: 'booking' } },
  { action: 'form', value: 'source-form', spec: { kind: 'form', formId: 'source-form' } },
  { action: 'booking_history', value: '', spec: { kind: 'booking_history' } },
  { action: 'visit_stamp', value: '', spec: { kind: 'visit_stamp' } },
  { action: 'booking', value: 'source-menu', spec: { kind: 'booking', menuId: 'source-menu' } },
  { action: 'visit_stamp', value: 'source-card', spec: { kind: 'visit_stamp', cardId: 'source-card' } },
];
async function tapFixture(place: 'card' | 'carousel' | 'card_asset' | 'rich_message' | 'rich_menu', choice: typeof tapChoices[number]) {
  const f = await fixture(place === 'rich_menu' ? 'rich_menu' : 'template');
  f.raw.exec(`INSERT INTO forms(id,name) VALUES ('source-form','質問'),('target-form','質問');
    INSERT INTO form_accounts(form_id,line_account_id) VALUES ('source-form','source'),('target-form','a');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('source-menu','source','相談',30,0),('target-menu','a','相談',30,0);
    INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json) VALUES ('source-card','tenant','来店','{}'),('target-card','tenant','来店','{}');
    INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES ('source-card','source'),('target-card','a');`);
  const locator = choice.spec ? hqLiffActionLocator(choice.spec) : choice.value;
  const lineAction = choice.action === 'message' ? { type: 'message', label: '送る', text: choice.value } : { type: 'uri', label: '開く', uri: locator };
  let definition: Record<string, unknown> = { ...f.message, media: [] };
  if (place === 'card') definition = { ...definition, template: { ...f.message.template, messageType: 'flex', messageContent: '{}' }, card: { format: 'flex', title: '案内', body: locator, buttons: [{ id: 'one', label: '開く', action: choice.action, value: choice.value }] } };
  if (place === 'carousel') definition = { ...definition, template: { ...f.message.template, messageType: 'carousel', messageContent: JSON.stringify([{ title: '案内', text: locator, actions: [lineAction] }]) } };
  if (place === 'card_asset') definition = { ...definition, asset: { kind: 'card_message', payload: { cards: [{ title: '案内', description: '本文', actionType: choice.action === 'message' ? 'message' : 'uri', ...(choice.action === 'message' ? { actionText: choice.value } : { actionUrl: locator }) }] } } };
  if (place === 'rich_menu') {
    const intent = choice.action === 'message' ? 'text' : choice.action;
    const actionData = choice.action === 'url' ? { uri: locator } : choice.action === 'message' ? { text: choice.value }
      : choice.action === 'booking' && choice.value ? { menuId: choice.value } : choice.action === 'visit_stamp' && choice.value ? { cardId: choice.value } : {};
    for (const page of f.rich.richMenu.pages) page.areas = [{ ...page.areas[0], actionType: choice.action === 'message' ? 'message' : 'uri', actionData, intent, ...(choice.action === 'form' ? { formId: choice.value } : {}) }] as typeof page.areas;
    definition = f.rich;
  }
  if (place === 'rich_message') {
    const base = 'https://example.invalid/source-map';
    const media = [240, 300, 460, 700, 1040].map(width => {
      const original = f.message.media[0], id = `map-${width}`, versionId = `map-v-${width}`, r2Key = `hq-templates/tenant/map/${width}`;
      f.objects.set(r2Key, { ...f.objects.get('hq-templates/tenant/image1')!, etag: `source-${width}` });
      f.raw.prepare("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key,public_url) VALUES (?,'source','image',?,'image/png',3,?,?)").run(id, `${width}.png`, r2Key, `${base}/${width}`);
      f.raw.prepare("INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,content_hash,scan_status) VALUES (?,?,1,?,'image/png',3,?,'verified')").run(versionId, id, r2Key, original.contentHash);
      return { ...original, id, versionId, r2Key, publicUrl: `${base}/${width}`, filename: `${width}.png` };
    });
    definition = { ...definition, media, asset: { kind: 'rich_message', payload: { imageUrl: `${base}/1040`, baseUrl: base, baseSize: { width: 1040, height: 1040 }, tapAreas: [{ x: 0, y: 0, width: 100, height: 100, actionType: choice.action === 'message' ? 'message' : 'uri', ...(choice.action === 'message' ? { text: choice.value } : { uri: locator }) }] } } };
  }
  const json = JSON.stringify(definition);
  f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json, await digest(json));
  return { ...f, locator };
}
describe('押したら6つ × 統括の配布', () => {
  test.each(['card', 'carousel', 'card_asset'] as const)('%s の既存LIFFリンクを店ごとに置き換え、本文は保つ', async place => {
    const url = 'https://liff.line.me/liff-source/?page=salon-book&view=history';
    const f = await tapFixture(place, { action: 'url', value: url });
    const source = f.raw.prepare("SELECT definition_json FROM hq_template_versions WHERE id='v'").get();
    for (const account of ['a', 'b']) {
      expect(await f.execute(await f.preflight(account))).toMatchObject({status:'succeeded'});
      if (place === 'card_asset') {
        const row = f.raw.prepare('SELECT payload_json FROM broadcast_message_assets WHERE line_account_id=?').get(account) as {payload_json:string};
        expect(JSON.parse(row.payload_json).cards[0].actionUrl).toBe(`https://liff.line.me/liff-${account}/?page=salon-book&view=history`);
      } else {
        const row = f.raw.prepare('SELECT message_content FROM templates WHERE line_account_id=?').get(account) as {message_content:string};
        const content = JSON.parse(row.message_content);
        expect(place === 'card' ? content.footer.contents[0].action.uri : content[0].actions[0].uri).toBe(`https://liff.line.me/liff-${account}/?page=salon-book&view=history`);
        expect(place === 'card' ? content.body.contents[1].text : content[0].text).toBe(url);
      }
    }
    expect(f.raw.prepare("SELECT definition_json FROM hq_template_versions WHERE id='v'").get()).toEqual(source);
    f.raw.exec("UPDATE line_accounts SET liff_id=NULL WHERE id='c'");
    await expect(f.preflight('c')).rejects.toMatchObject({code:'LIFF_UNAVAILABLE'});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM templates WHERE line_account_id='c'").get()).toEqual({n:0});
  });

  test.each(['card', 'carousel', 'card_asset', 'rich_message', 'rich_menu'] as const)('%s の6つと選択先ありを配布し読み戻す', async place => {
    for (const choice of tapChoices) {
      const f = await tapFixture(place, choice);
      expect(await f.execute(await f.preflight())).toMatchObject({ status: 'succeeded' });
      let result: { type: string; uri?: string; text?: string };
      if (place === 'rich_menu') {
        const row = f.raw.prepare('SELECT intent,action_type,action_data,form_id FROM rich_menu_areas ORDER BY rowid LIMIT 1').get() as { intent: string; action_type: string; action_data: string; form_id: string | null };
        expect(row.intent).toBe(choice.action === 'message' ? 'text' : choice.action);
        result = { type: row.action_type, ...JSON.parse(row.action_data) };
        if (choice.action === 'form') expect(row.form_id).toBe('target-form');
      } else if (place === 'card_asset') {
        const row = f.raw.prepare("SELECT payload_json FROM broadcast_message_assets WHERE line_account_id='a'").get() as { payload_json: string };
        const card = JSON.parse(row.payload_json).cards[0]; result = { type: card.actionType, uri: card.actionUrl, text: card.actionText };
      } else if (place === 'rich_message') {
        const row = f.raw.prepare("SELECT payload_json FROM broadcast_message_assets WHERE line_account_id='a'").get() as { payload_json: string };
        const tap = JSON.parse(row.payload_json).tapAreas[0]; result = { type: tap.actionType, uri: tap.uri, text: tap.text };
      } else {
        const row = f.raw.prepare("SELECT message_content FROM templates WHERE line_account_id='a'").get() as { message_content: string };
        const content = JSON.parse(row.message_content);
        result = place === 'card' ? content.footer.contents[0].action : content[0].actions[0];
        // 同じ仮URLを説明に書いた場合はそのまま残す。
        expect(place === 'card' ? content.body.contents[1].text : content[0].text).toBe(f.locator);
      }
      expect(result.type).toBe(choice.action === 'message' ? 'message' : 'uri');
      if (choice.spec) {
        expect(result.uri).toContain('https://liff.line.me/liff-a/');
        expect(liffActionFromUrl(result.uri!)).toEqual(choice.action === 'form' ? { kind: 'form', formId: 'target-form' }
          : choice.action === 'booking' && choice.value ? { kind: 'booking', menuId: 'target-menu' }
          : choice.action === 'visit_stamp' && choice.value ? { kind: 'visit_stamp', cardId: 'target-card' } : choice.spec);
      } else if (choice.action === 'message') expect(result.text).toBe(choice.value);
      else expect(result.uri).toBe(choice.value);
      expect(f.raw.pragma('foreign_key_check')).toEqual([]);
    }
  });
  test.each(['card', 'carousel', 'card_asset', 'rich_message', 'rich_menu'] as const)('%s はLIFFなしの理由を返し、書き込みしない', async place => {
    const f = await tapFixture(place, tapChoices[2]); f.raw.exec("UPDATE line_accounts SET liff_id=NULL WHERE id='a'");
    await expect(f.preflight()).rejects.toMatchObject({ code: 'LIFF_UNAVAILABLE' });
    expect(f.bucket.put).not.toHaveBeenCalled();
    f.raw.exec("UPDATE hq_templates SET current_version_id='v' WHERE id='hq'");
    await expect(preflightDistribution(f.db, authority, 'hq', ['a'], f.bucket as unknown as R2Bucket)).rejects.toMatchObject({ code: 'LIFF_UNAVAILABLE' });
  });
  test.each(['card', 'carousel', 'card_asset', 'rich_message', 'rich_menu'] as const)('%s は事前検査後のLIFF変更を拒否', async place => {
    const f = await tapFixture(place, tapChoices[2]), c = await f.preflight();
    f.raw.exec("UPDATE line_accounts SET liff_id='changed' WHERE id='a'");
    expect(await f.execute(c)).toMatchObject({ status: 'version_conflict' });
    expect(f.bucket.put).not.toHaveBeenCalled();
  });
});
describe('DB-bound R2 store executor',()=>{
  test('three stores get independent draft rich menus and committed owned objects',async()=>{
    const f=await fixture();for(const a of ['a','b','c'])expect((await f.execute(await f.preflight(a))).status).toBe('succeeded');
    expect(f.raw.prepare("SELECT COUNT(*) n FROM rich_menu_groups WHERE status='draft'").get()).toEqual({n:3});
    expect(f.raw.prepare("SELECT created_name FROM hq_template_distribution_results ORDER BY target_account_id").all()).toEqual(Array(3).fill({created_name:'Menu'}));
    const rows=f.raw.prepare('SELECT p.image_r2_key,p.line_richmenu_id,g.account_id FROM rich_menu_pages p JOIN rich_menu_groups g ON g.id=p.group_id').all() as Array<{image_r2_key:string;line_richmenu_id:string|null;account_id:string}>;
    expect(rows).toHaveLength(6);expect(rows.every(r=>r.line_richmenu_id===null&&r.image_r2_key.startsWith(`rich-menus/${r.account_id}/hq/`))).toBe(true);
    expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='committed'").get()).toEqual({n:6});expect(f.bucket.delete).not.toHaveBeenCalled();expect(f.raw.pragma('foreign_key_check')).toEqual([]);
  });
  test('message copies actual image into destination media and rewrites exact locator',async()=>{
    const f=await fixture('template'),c=await f.preflight();expect((await f.execute(c)).status).toBe('succeeded');
    const t=f.raw.prepare("SELECT message_content FROM templates WHERE line_account_id='a'").get() as {message_content:string},m=f.raw.prepare("SELECT id,r2_key FROM media WHERE line_account_id='a'").get() as {id:string;r2_key:string};
    expect(m.r2_key.startsWith('media/a/hq/')).toBe(true);expect(t.message_content).toBe(m.r2_key);expect(f.objects.get(m.r2_key)?.bytes).toEqual(new Uint8Array([1,2,3]));expect((await f.execute(c)).reused).toBe(true);expect(f.bucket.put).toHaveBeenCalledTimes(1);
  });
  test('simultaneous submissions and completed replay cannot duplicate execution',async()=>{
    const f=await fixture(),c=await f.preflight();const r=await Promise.all([f.execute(c),f.execute(c)]);expect(r.some(x=>x.status==='succeeded')).toBe(true);expect(f.bucket.put).toHaveBeenCalledTimes(2);expect((await f.execute(c)).status).toBe('succeeded');expect(f.bucket.put).toHaveBeenCalledTimes(2);
  });
  test('lost successful DB response preserves images and recovers committed result',async()=>{
    const f=await fixture(),c=await f.preflight();const db={prepare:f.db.prepare.bind(f.db),batch:async(s:D1PreparedStatement[])=>{await f.db.batch(s);throw new Error('lost response')}}as unknown as D1Database;
    expect((await f.execute(c,db)).status).toBe('succeeded');expect(f.bucket.delete).not.toHaveBeenCalled();expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='committed'").get()).toEqual({n:2});
  });
  test('unknown DB failure retries, becomes terminal, and cleans owned images',async()=>{
    const f=await fixture(),c=await f.preflight();f.raw.exec("CREATE TRIGGER reject_menu BEFORE INSERT ON rich_menu_groups BEGIN SELECT RAISE(ABORT,'fixture'); END");
    expect(await f.execute(c)).toMatchObject({status:'failed'});expect(f.bucket.delete).toHaveBeenCalledTimes(2);expect(f.raw.prepare('SELECT COUNT(*) n FROM rich_menu_groups').get()).toEqual({n:0});expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='cleaned'").get()).toEqual({n:2});
    const cleaned=f.raw.prepare("SELECT object_key,owner_token FROM hq_template_owned_r2_keys WHERE state='cleaned' LIMIT 1").get() as {object_key:string;owner_token:string};
    f.objects.set(cleaned.object_key,{bytes:new Uint8Array([1,2,3]),etag:'late',size:3,httpMetadata:{contentType:'image/png'},customMetadata:{ownerToken:cleaned.owner_token,contentHash:'late'}});
    f.raw.exec('DROP TRIGGER reject_menu');expect((await f.execute(c)).status).toBe('failed');expect(f.objects.has(cleaned.object_key)).toBe(false);expect(f.bucket.put).toHaveBeenCalledTimes(2);
  });
  test('lost PUT response is reconciled from the deterministic object and completes',async()=>{
    const f=await fixture(),c=await f.preflight(),put=f.bucket.put.getMockImplementation()!;f.bucket.put.mockImplementationOnce(async(...args)=>{await put(...args);throw new Error('lost PUT response')});
    expect(await f.execute(c)).toMatchObject({status:'succeeded'});expect(f.bucket.delete).not.toHaveBeenCalled();expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='committed'").get()).toEqual({n:2});
  });
  test('a stale staged attempt is fenced, replaced, and cannot commit or retain its objects',async()=>{
    const f=await fixture(),c=await f.preflight(),put=f.bucket.put.getMockImplementation()!;
    let release!:()=>void,entered!:()=>void,oldKey='';
    const gate=new Promise<void>(resolve=>{release=resolve}),started=new Promise<void>(resolve=>{entered=resolve});
    f.bucket.put.mockImplementationOnce(async(...args)=>{oldKey=args[0];entered();await gate;return put(...args)});
    const first=f.execute(c);
    await started;
    f.raw.prepare("UPDATE hq_template_distribution_results SET started_at='2000-01-01T00:00:00.000Z' WHERE run_id='run' AND target_account_id='a'").run();
    const replacement=await f.execute(c);
    expect(replacement.status).toBe('succeeded');
    release();
    expect((await first).status).toBe('succeeded');
    expect(f.raw.prepare("SELECT attempt_count,status FROM hq_template_distribution_results WHERE run_id='run' AND target_account_id='a'").get()).toEqual({attempt_count:3,status:'succeeded'});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='committed'").get()).toEqual({n:2});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='cleaned'").get()).toEqual({n:1});
    expect(f.objects.has(oldKey)).toBe(false);
    const committed=f.raw.prepare("SELECT object_key FROM hq_template_owned_r2_keys WHERE state='committed'").all() as {object_key:string}[];
    expect(committed.every(row=>f.objects.has(row.object_key))).toBe(true);
  });
  test('an expired stale claim becomes terminal and cleans its staged object',async()=>{
    const f=await fixture(),c=await f.preflight(),put=f.bucket.put.getMockImplementation()!;
    let release!:()=>void,entered!:()=>void,oldKey='';
    const gate=new Promise<void>(resolve=>{release=resolve}),started=new Promise<void>(resolve=>{entered=resolve});
    f.bucket.put.mockImplementationOnce(async(...args)=>{oldKey=args[0];const result=await put(...args);entered();await gate;return result});
    const first=f.execute(c);
    await started;
    f.raw.prepare("UPDATE hq_template_distribution_results SET started_at='2000-01-01T00:00:00.000Z' WHERE run_id='run' AND target_account_id='a'").run();
    f.raw.prepare("UPDATE hq_template_preflights SET expires_at='2000-01-01T00:00:00.000Z' WHERE id='preflight-a'").run();
    expect(await f.execute(c)).toMatchObject({status:'version_conflict'});
    expect(f.objects.has(oldKey)).toBe(false);
    expect(f.raw.prepare("SELECT status,error_code FROM hq_template_distribution_results WHERE run_id='run' AND target_account_id='a'").get()).toEqual({status:'version_conflict',error_code:'PREFLIGHT_EXPIRED'});
    release();
    expect((await first).status).toBe('version_conflict');
    expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='cleaned'").get()).toEqual({n:1});
  });
  test('definite owner conflict cleans only this attempt earlier objects',async()=>{
    const f=await fixture(),c=await f.preflight(),put=f.bucket.put.getMockImplementation()!;let calls=0,foreignKey='';
    f.bucket.put.mockImplementation(async(key,data,opts)=>{if(++calls===2){foreignKey=key;f.objects.set(key,{bytes:data,etag:'other',size:data.length,httpMetadata:{contentType:'image/png'},customMetadata:{ownerToken:'other',contentHash:'other'}});return null}return put(key,data,opts)});
    expect(await f.execute(c)).toMatchObject({status:'failed',cleanupPending:true});expect(f.objects.has(foreignKey)).toBe(true);expect(f.bucket.delete).toHaveBeenCalledTimes(1);expect(f.bucket.delete).not.toHaveBeenCalledWith(foreignKey);expect(f.raw.prepare('SELECT COUNT(*) n FROM rich_menu_groups').get()).toEqual({n:0});
  });
  test('foreign source account or prefix fails before any image writes',async()=>{
    const f=await fixture('template');f.raw.exec("UPDATE templates SET line_account_id='foreign' WHERE id='source-template'");await expect(f.preflight()).rejects.toMatchObject({code:'SOURCE_ACCOUNT_UNAVAILABLE'});expect(f.bucket.put).not.toHaveBeenCalled();
    const g=await fixture();g.rich.richMenu.pages[0].imageR2Key='hq-templates/other/image1';const json=JSON.stringify(g.rich);g.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));await expect(g.preflight()).rejects.toThrow('IMAGE_SCOPE_MISMATCH');expect(g.bucket.put).not.toHaveBeenCalled();
  });
  test('published overwrite rejected without writing images',async()=>{
    const f=await fixture();f.raw.exec("INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size,status) VALUES ('existing','a','Menu','Open','large','published')");expect((await f.execute(await f.preflight('a','overwrite'))).status).toBe('failed');expect(f.bucket.put).not.toHaveBeenCalled();expect(f.raw.prepare("SELECT status FROM rich_menu_groups WHERE id='existing'").get()).toEqual({status:'published'});
  });
  test('actual source hash is checked even when byte count is unchanged',async()=>{
    const f=await fixture('template'),c=await f.preflight();f.objects.get('hq-templates/tenant/image1')!.bytes=new Uint8Array([9,9,9]);expect((await f.execute(c)).status).toBe('failed');expect(f.bucket.put).not.toHaveBeenCalled();
  });
  test('actual stream overflow is stopped before writing copied images',async()=>{
    const f=await fixture(),c=await f.preflight();
    f.bucket.get.mockImplementation(async(key)=>{const o=f.objects.get(key)!;return {...o,body:new ReadableStream<Uint8Array>({start(c){c.enqueue(new Uint8Array(4));c.close()}}),arrayBuffer:async()=>new Uint8Array(4).buffer}});
    expect((await f.execute(c)).status).toBe('failed');expect(f.bucket.put).not.toHaveBeenCalled();
  });
  test('rich references reuse only exact destination same-name resources',async()=>{
    const f=await fixture();
    f.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES ('source-tag','ＶＩＰ','source'),('local-tag','vip','a'),('foreign-tag','vip','foreign')");
    (f.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).tagIds=['source-tag'];
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    expect((await f.execute(await f.preflight())).status).toBe('succeeded');
    expect(f.raw.prepare("SELECT tag_ids FROM rich_menu_areas WHERE tag_ids<>'[]' AND tag_ids IS NOT NULL").get()).toEqual({tag_ids:'["local-tag"]'});
  });
  test('rich-menu preflight exposes and execution binds every destination reference id and revision',async()=>{
    const f=await fixture();
    f.raw.exec(`
      INSERT INTO tags(id,name,line_account_id) VALUES ('source-tag','Tag','source'),('local-tag','Tag','a');
      INSERT INTO forms(id,name) VALUES ('source-form','Form'),('local-form','Form');
      INSERT INTO form_accounts(form_id,line_account_id,created_at) VALUES ('source-form','source','now'),('local-form','a','now');
      INSERT INTO scenarios(id,name,trigger_type,line_account_id,is_active) VALUES ('source-scenario','Scenario','manual','source',1),('local-scenario','Scenario','manual','a',1);
      INSERT INTO templates(id,name,message_type,message_content,line_account_id) VALUES ('local-template','Source','text','fixture','a');
    `);
    const areas=f.rich.richMenu.pages[0].areas as Array<Record<string,unknown>>;
    Object.assign(areas[0],{tagIds:['source-tag'],scenarioId:'source-scenario'});
    areas.push({id:'form-area',bounds:{x:100,y:0,width:100,height:100},actionType:'uri',actionData:{},intent:'form',formId:'source-form',label:'フォーム'});
    areas.push({id:'template-area',bounds:{x:200,y:0,width:100,height:100},actionType:'postback',actionData:{},intent:'template',templateId:'source-template',label:'テンプレ'});
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const info=await inspectR2RuntimeStore(f.binding,'a');
    const refs=info.items.filter(item=>item.itemKind!=='rich_menu');
    expect(refs.map(item=>[item.sourceId,item.targetId,item.allowedModes])).toEqual([
      ['form:source-form','local-form',['overwrite']],
      ['scenario:source-scenario','local-scenario',['overwrite']],
      ['tag:source-tag','local-tag',['overwrite']],
      ['template:source-template','local-template',['overwrite']],
    ]);
    expect(refs.every(item=>typeof item.expectedRevision==='string'&&item.expectedRevision.startsWith('['))).toBe(true);
    const context=await f.preflight();
    const selected=context.resolutions.find(item=>item.sourceId==='tag:source-tag')!;
    await expect(f.execute({...context,resolutions:context.resolutions.map(item=>item===selected?{...item,targetId:'foreign-tag'}:item)})).rejects.toMatchObject({code:'SELECTION_REQUIRED'});
    expect(f.bucket.put).not.toHaveBeenCalled();
    f.raw.prepare("UPDATE tags SET version=version+1 WHERE id='local-tag'").run();
    expect(await f.execute(context)).toMatchObject({status:'version_conflict'});
    expect(f.bucket.put).not.toHaveBeenCalled();
  });
  test('rich-menu scenario side effects point to the destination account scenario',async()=>{
    const f=await fixture();f.raw.exec("INSERT INTO scenarios(id,name,trigger_type,line_account_id,is_active) VALUES ('source-scenario','ご案内','manual','source',1),('local-scenario','ご案内','manual','a',1)");(f.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-scenario';
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    expect((await f.execute(await f.preflight())).status).toBe('succeeded');
    const action=f.raw.prepare("SELECT action_data FROM rich_menu_areas WHERE action_data LIKE '%scenarioId%'").get() as {action_data:string};
    expect(JSON.parse(action.action_data)).toMatchObject({scenarioId:'local-scenario'});
  });
  test('missing destination scenario is cloned inactive in the same batch',async()=>{
    const f=await fixture();f.raw.exec("INSERT INTO scenarios(id,name,trigger_type,line_account_id,is_active) VALUES ('source-scenario','ご案内','manual','source',1)");(f.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-scenario';
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const context=await f.preflight();
    const reference=context.resolutions.find(item=>item.sourceId==='scenario:source-scenario')!;
    expect(reference).toMatchObject({mode:'create',itemKind:'scenario'});
    expect(reference.targetId).toMatch(/^[a-f0-9]{32}$/);
    expect((await f.execute(context)).status).toBe('succeeded');
    expect(f.raw.prepare('SELECT name,line_account_id,is_active FROM scenarios WHERE id=?').get(reference.targetId)).toEqual({name:'ご案内',line_account_id:'a',is_active:0});
    const action=f.raw.prepare("SELECT action_data FROM rich_menu_areas WHERE action_data LIKE '%scenarioId%'").get() as {action_data:string};
    expect(JSON.parse(action.action_data)).toMatchObject({scenarioId:reference.targetId});
  });

  test('rich menu clones a dependent scenario graph and remaps every reference in one batch',async()=>{
    const f=await fixture();
    f.raw.exec(`
      INSERT INTO tags(id,name,line_account_id) VALUES ('source-trigger-tag','開始タグ','source'),('source-action-tag','完了タグ','source');
      INSERT INTO templates(id,name,message_type,message_content,line_account_id,published_version) VALUES ('source-graph-template','案内テンプレート','text','テンプレート本文','source',1);
      INSERT INTO scenarios(id,name,trigger_type,trigger_tag_id,on_complete_mode,on_complete_scenario_id,line_account_id,is_active) VALUES
        ('source-child','次の案内','manual',NULL,'pause',NULL,'source',1),
        ('source-root','複雑な案内','tag_added','source-trigger-tag','move','source-child','source',1);
      INSERT INTO scenario_steps(id,scenario_id,step_order,message_type,message_content,template_id,on_reach_tag_id) VALUES
        ('source-child-step','source-child',1,'text','次です',NULL,NULL),
        ('source-root-step','source-root',1,'text','控え','source-graph-template','source-action-tag');
      INSERT INTO scenario_actions(id,scenario_id,hook,step_id,sort_order,action_type,config_json) VALUES
        ('source-tag-action','source-root','step_sent','source-root-step',0,'tag','{"op":"add","tagIds":["source-action-tag"]}'),
        ('source-next-action','source-root','scenario_completed',NULL,1,'scenario','{"op":"start","scenarioId":"source-child"}'),
        ('source-template-action','source-root','scenario_completed',NULL,2,'send_template','{"templateId":"source-graph-template"}');
      INSERT INTO scenario_triggers(id,scenario_id,kind,tag_id) VALUES
        ('source-friend-trigger','source-root','friend_add',NULL),
        ('source-tag-trigger','source-root','tag_added','source-trigger-tag');
    `);
    (f.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-root';
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const context=await f.preflight();
    expect(context.resolutions.filter(row=>row.itemKind!=='rich_menu').map(row=>row.sourceId)).toEqual([
      'scenario:source-child','scenario:source-root','tag:source-action-tag','tag:source-trigger-tag','template:source-graph-template',
    ]);
    expect((await f.execute(context)).status).toBe('succeeded');
    const scenarios=f.raw.prepare("SELECT id,name,is_active,on_complete_scenario_id,trigger_tag_id FROM scenarios WHERE line_account_id='a' ORDER BY name").all() as Array<Record<string,unknown>>;
    expect(scenarios).toHaveLength(2);expect(scenarios.every(row=>row.is_active===0)).toBe(true);
    const root=scenarios.find(row=>row.name==='複雑な案内')!,child=scenarios.find(row=>row.name==='次の案内')!;
    expect(root.on_complete_scenario_id).toBe(child.id);expect(root.trigger_tag_id).not.toBe('source-trigger-tag');
    const step=f.raw.prepare('SELECT id,template_id,on_reach_tag_id,is_draft FROM scenario_steps WHERE scenario_id=?').get(root.id) as Record<string,unknown>;
    expect(step).toMatchObject({is_draft:1});expect(step.template_id).not.toBe('source-graph-template');expect(step.on_reach_tag_id).not.toBe('source-action-tag');
    const configs=(f.raw.prepare('SELECT config_json FROM scenario_actions WHERE scenario_id=? ORDER BY sort_order').all(root.id) as Array<{config_json:string}>).map(row=>JSON.parse(row.config_json));
    expect(JSON.stringify(configs)).not.toContain('source-');
    expect(f.raw.prepare('SELECT COUNT(*) n FROM scenario_triggers WHERE scenario_id=?').get(root.id)).toEqual({n:2});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM rich_menu_groups WHERE account_id='a'").get()).toEqual({n:1});
    expect(f.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('scenario graph reuses an exact destination name and binds the cloned parent to it',async()=>{
    const f=await fixture();
    f.raw.exec("INSERT INTO scenarios(id,name,trigger_type,on_complete_mode,line_account_id,is_active) VALUES ('source-child','次の案内','manual','pause','source',1),('source-root','親案内','manual','move','source',1),('local-child','次の案内','manual','pause','a',1); UPDATE scenarios SET on_complete_scenario_id='source-child' WHERE id='source-root'");
    (f.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-root';
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const context=await f.preflight(),child=context.resolutions.find(row=>row.sourceId==='scenario:source-child')!;
    expect(child).toMatchObject({mode:'overwrite',targetId:'local-child'});
    expect((await f.execute(context)).status).toBe('succeeded');
    expect(f.raw.prepare("SELECT on_complete_scenario_id FROM scenarios WHERE line_account_id='a' AND name='親案内'").get()).toEqual({on_complete_scenario_id:'local-child'});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM scenarios WHERE line_account_id='a' AND name='次の案内'").get()).toEqual({n:1});
  });

  test('a later distribution reuses the exact inactive unpublished scenario drafts created by this template version',async()=>{
    const f=await fixture();
    f.raw.exec("INSERT INTO scenarios(id,name,trigger_type,on_complete_mode,line_account_id,is_active) VALUES ('source-child','次の案内','manual','pause','source',1),('source-root','親案内','manual','move','source',1); UPDATE scenarios SET on_complete_scenario_id='source-child' WHERE id='source-root'");
    (f.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-root';
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const first=await f.preflight();
    expect((await f.execute(first)).status).toBe('succeeded');
    const created=first.resolutions.filter(row=>row.itemKind==='scenario').map(row=>row.targetId).sort();
    expect(f.raw.prepare("SELECT COUNT(*) n FROM scenarios WHERE line_account_id='a' AND is_active=0 AND current_published_version_id IS NULL").get()).toEqual({n:2});

    const second=await f.preflight('a','overwrite','run-2'),reused=second.resolutions.filter(row=>row.itemKind==='scenario');
    expect(reused.every(row=>row.mode==='overwrite')).toBe(true);
    expect(reused.map(row=>row.targetId).sort()).toEqual(created);
    expect((await f.execute(second)).status).toBe('succeeded');
    expect(f.raw.prepare("SELECT COUNT(*) n FROM scenarios WHERE line_account_id='a'").get()).toEqual({n:2});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM rich_menu_groups WHERE account_id='a'").get()).toEqual({n:1});
    expect(f.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('inactive scenario drafts not generated by this distribution remain unavailable and ambiguous',async()=>{
    const invalid=await fixture();
    invalid.raw.exec("INSERT INTO scenarios(id,name,trigger_type,on_complete_mode,line_account_id,is_active) VALUES ('source-root','親案内','manual','pause','source',1),('unrelated-draft','親案内','manual','pause','a',0)");
    (invalid.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-root';
    let json=JSON.stringify(invalid.rich);invalid.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    await expect(invalid.preflight()).rejects.toMatchObject({code:'REFERENCE_UNAVAILABLE'});
    expect(invalid.bucket.put).not.toHaveBeenCalled();

    const ambiguous=await fixture();
    ambiguous.raw.exec("INSERT INTO scenarios(id,name,trigger_type,on_complete_mode,line_account_id,is_active) VALUES ('source-root','親案内','manual','pause','source',1),('local-active','親案内','manual','pause','a',1),('local-inactive','親案内','manual','pause','a',0)");
    (ambiguous.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-root';
    json=JSON.stringify(ambiguous.rich);ambiguous.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    await expect(ambiguous.preflight()).rejects.toMatchObject({code:'REFERENCE_UNAVAILABLE'});
    expect(ambiguous.bucket.put).not.toHaveBeenCalled();
  });

  test('scenario graph revision conflict and cycle fail before rich-menu R2 writes',async()=>{
    const changed=await fixture();
    changed.raw.exec("INSERT INTO scenarios(id,name,trigger_type,on_complete_mode,line_account_id,is_active) VALUES ('source-root','案内','manual','pause','source',1); INSERT INTO scenario_actions(id,scenario_id,hook,action_type,config_json) VALUES ('source-action','source-root','scenario_completed','send_message','{\"content\":\"完了\"}')");
    (changed.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-root';
    let json=JSON.stringify(changed.rich);changed.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const context=await changed.preflight();changed.raw.exec("UPDATE scenario_actions SET config_json='{\"content\":\"変更\"}' WHERE id='source-action'");
    expect(await changed.execute(context)).toMatchObject({status:'version_conflict'});expect(changed.bucket.put).not.toHaveBeenCalled();

    const cyclic=await fixture();
    cyclic.raw.exec("INSERT INTO scenarios(id,name,trigger_type,on_complete_mode,on_complete_scenario_id,line_account_id,is_active) VALUES ('source-a','A','manual','move','source-b','source',1),('source-b','B','manual','move','source-a','source',1)");
    (cyclic.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).scenarioId='source-a';
    json=JSON.stringify(cyclic.rich);cyclic.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    await expect(cyclic.preflight()).rejects.toMatchObject({code:'UNSUPPORTED_REFERENCE'});expect(cyclic.bucket.put).not.toHaveBeenCalled();
  });

  test('missing portable tag, form, scenario and text template are cloned and bound atomically',async()=>{
    const f=await fixture();
    f.raw.exec(`
      INSERT INTO tags(id,name,line_account_id) VALUES ('source-tag','会員','source');
      INSERT INTO forms(id,name,description,fields,layout) VALUES ('source-form','申込','説明','[]','[]');
      INSERT INTO form_accounts(form_id,line_account_id) VALUES ('source-form','source');
      INSERT INTO scenarios(id,name,trigger_type,line_account_id,is_active) VALUES ('source-scenario','案内','manual','source',1);
      INSERT INTO scenario_steps(id,scenario_id,step_order,delay_minutes,message_type,message_content,is_draft) VALUES ('source-step','source-scenario',1,0,'text','安全な本文',0);
    `);
    const areas=f.rich.richMenu.pages[0].areas as Array<Record<string,unknown>>;
    Object.assign(areas[0],{tagIds:['source-tag'],scenarioId:'source-scenario'});
    areas.push({id:'form-area',bounds:{x:100,y:0,width:100,height:100},actionType:'uri',actionData:{},intent:'form',formId:'source-form',label:'フォーム'});
    areas.push({id:'template-area',bounds:{x:200,y:0,width:100,height:100},actionType:'postback',actionData:{},intent:'template',templateId:'source-template',label:'テンプレ'});
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const info=await inspectR2RuntimeStore(f.binding,'a'),references=info.items.filter(item=>item.itemKind!=='rich_menu');
    expect(references.map(item=>[item.itemKind,'operation' in item?item.operation:undefined,item.allowedModes,item.duplicate])).toEqual([
      ['form','create',['create'],false],['scenario','create',['create'],false],['tag','create',['create'],false],['template','create',['create'],false],
    ]);
    const context=await f.preflight();
    expect((await f.execute(context)).status).toBe('succeeded');
    const byKind=Object.fromEntries(context.resolutions.filter(item=>item.itemKind!=='rich_menu').map(item=>[item.itemKind,item.targetId]));
    expect(f.raw.prepare('SELECT line_account_id,status FROM tags WHERE id=?').get(byKind.tag)).toEqual({line_account_id:'a',status:'active'});
    expect(f.raw.prepare('SELECT is_active,status FROM forms WHERE id=?').get(byKind.form)).toEqual({is_active:0,status:'active'});
    expect(f.raw.prepare('SELECT line_account_id FROM form_accounts WHERE form_id=?').get(byKind.form)).toEqual({line_account_id:'a'});
    expect(f.raw.prepare('SELECT line_account_id,is_active FROM scenarios WHERE id=?').get(byKind.scenario)).toEqual({line_account_id:'a',is_active:0});
    expect(f.raw.prepare('SELECT message_content,is_draft FROM scenario_steps WHERE scenario_id=?').get(byKind.scenario)).toEqual({message_content:'安全な本文',is_draft:1});
    expect(f.raw.prepare('SELECT line_account_id,message_type,message_content FROM templates WHERE id=?').get(byKind.template)).toEqual({line_account_id:'a',message_type:'text',message_content:'fixture'});
    const areaRows=f.raw.prepare('SELECT action_data,tag_ids,form_id,template_id FROM rich_menu_areas ORDER BY id').all() as Array<Record<string,string|null>>;
    expect(areaRows.some(row=>row.form_id===byKind.form)).toBe(true);
    expect(areaRows.some(row=>row.template_id===byKind.template)).toBe(true);
    expect(areaRows.some(row=>row.tag_ids===JSON.stringify([byKind.tag]))).toBe(true);
    expect(areaRows.some(row=>row.action_data?.includes(String(byKind.scenario)))).toBe(true);
    expect(f.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('a source revision or newly-created same-name target invalidates create before R2 writes',async()=>{
    const changed=await fixture();
    changed.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES ('source-tag','会員','source')");
    (changed.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).tagIds=['source-tag'];
    let json=JSON.stringify(changed.rich);changed.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const sourceContext=await changed.preflight();
    changed.raw.exec("UPDATE tags SET description='変更後',version=version+1 WHERE id='source-tag'");
    expect(await changed.execute(sourceContext)).toMatchObject({status:'version_conflict'});
    expect(changed.bucket.put).not.toHaveBeenCalled();

    const raced=await fixture();
    raced.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES ('source-tag','会員','source')");
    (raced.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>).tagIds=['source-tag'];
    json=JSON.stringify(raced.rich);raced.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const targetContext=await raced.preflight();
    raced.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES ('concurrent-tag','会員','a')");
    expect(await raced.execute(targetContext)).toMatchObject({status:'version_conflict'});
    expect(raced.bucket.put).not.toHaveBeenCalled();

    const movedOwner=await fixture();
    movedOwner.raw.exec("INSERT INTO forms(id,name,fields,layout) VALUES ('source-form','申込','[]','[]'); INSERT INTO form_accounts(form_id,line_account_id) VALUES ('source-form','source')");
    Object.assign(movedOwner.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>,{actionType:'uri',actionData:{},intent:'form',formId:'source-form',label:'フォーム'});
    json=JSON.stringify(movedOwner.rich);movedOwner.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const ownerContext=await movedOwner.preflight();
    movedOwner.raw.exec("UPDATE line_accounts SET tenant_id='other' WHERE id='source'");
    expect(await movedOwner.execute(ownerContext)).toMatchObject({status:'version_conflict'});
    expect(movedOwner.bucket.put).not.toHaveBeenCalled();
  });

  test('ambiguous destination references and non-portable source dependencies fail closed',async()=>{
    const ambiguous=await fixture();
    ambiguous.raw.exec("INSERT INTO forms(id,name) VALUES ('source-form','申込'),('target-form-1','申込'),('target-form-2','申込'); INSERT INTO form_accounts(form_id,line_account_id) VALUES ('source-form','source'),('target-form-1','a'),('target-form-2','a')");
    Object.assign(ambiguous.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>,{actionType:'uri',actionData:{},intent:'form',formId:'source-form',label:'フォーム'});
    let json=JSON.stringify(ambiguous.rich);ambiguous.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    await expect(ambiguous.preflight()).rejects.toThrow('REFERENCE_UNAVAILABLE');
    expect(ambiguous.bucket.put).not.toHaveBeenCalled();

    const unsupported=await fixture();
    unsupported.raw.exec("UPDATE templates SET message_type='image',message_content='media/source/image' WHERE id='source-template'");
    Object.assign(unsupported.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>,{actionType:'postback',actionData:{},intent:'template',templateId:'source-template',label:'テンプレ'});
    json=JSON.stringify(unsupported.rich);unsupported.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    await expect(unsupported.preflight()).rejects.toThrow('UNSUPPORTED_REFERENCE');
    expect(unsupported.bucket.put).not.toHaveBeenCalled();

    const formDependency=await fixture();
    formDependency.raw.exec(`INSERT INTO forms(id,name,fields,layout) VALUES ('source-form','申込','[{"name":"email","friendFieldId":"source-field"}]','[]'); INSERT INTO form_accounts(form_id,line_account_id) VALUES ('source-form','source')`);
    Object.assign(formDependency.rich.richMenu.pages[0].areas[0] as unknown as Record<string,unknown>,{actionType:'uri',actionData:{},intent:'form',formId:'source-form',label:'フォーム'});
    json=JSON.stringify(formDependency.rich);formDependency.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    await expect(formDependency.preflight()).rejects.toThrow('UNSUPPORTED_REFERENCE');
    expect(formDependency.bucket.put).not.toHaveBeenCalled();
  });

  test('a dependency clone failure rolls back every DB row in the rich-menu batch',async()=>{
    const f=await fixture();
    f.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES ('source-tag','会員','source'); INSERT INTO forms(id,name,fields,layout) VALUES ('source-form','申込','[]','[]'); INSERT INTO form_accounts(form_id,line_account_id) VALUES ('source-form','source')");
    const areas=f.rich.richMenu.pages[0].areas as Array<Record<string,unknown>>;
    Object.assign(areas[0],{tagIds:['source-tag']});
    areas.push({id:'form-area',bounds:{x:100,y:0,width:100,height:100},actionType:'uri',actionData:{},intent:'form',formId:'source-form',label:'フォーム'});
    const json=JSON.stringify(f.rich);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
    const context=await f.preflight();
    f.raw.exec("CREATE TRIGGER reject_cloned_form_owner BEFORE INSERT ON form_accounts WHEN NEW.line_account_id='a' BEGIN SELECT RAISE(ABORT,'fixture'); END");
    expect(await f.execute(context)).toMatchObject({status:'failed'});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM tags WHERE line_account_id='a'").get()).toEqual({n:0});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM form_accounts WHERE line_account_id='a'").get()).toEqual({n:0});
    expect(f.raw.prepare("SELECT COUNT(*) n FROM rich_menu_groups WHERE account_id='a'").get()).toEqual({n:0});
    expect(f.raw.pragma('foreign_key_check')).toEqual([]);
  });

});

test('リサーチの回答後に使う店舗のマーク・リマインダ・通知先を照合し付け替える', async () => {
 const f=await fixture('template');
 for(const [id,account] of [['source-mark','source'],['target-mark','a']]) {
  f.raw.prepare("INSERT INTO support_marks(id,name) VALUES (?,'確認済み')").run(id);
  f.raw.prepare("INSERT INTO support_mark_scopes(mark_id,tenant_id,line_account_id,created_at) VALUES (?,'tenant',?,'now')").run(id,account);
 }
 for(const [id,account] of [['source-reminder','source'],['target-reminder','a']]) f.raw.prepare("INSERT INTO reminders(id,name,line_account_id,lifecycle_status) VALUES (?,'次の案内',?,'published')").run(id,account);
 for(const [id,account] of [['source-notice','source'],['target-notice','a']]) f.raw.prepare("INSERT INTO notification_rules(id,name,line_account_id,event_type) VALUES (?,'回答通知',?,'manual')").run(id,account);
 const answerActions=[{actionType:'support_mark',config:{markId:'source-mark'}},{actionType:'reminder',config:{reminderId:'source-reminder'}},{actionType:'notify_staff',config:{notificationRuleId:'source-notice',notificationRuleVersion:1,message:'回答されました'}}];
 const definition={...f.message,media:[],asset:{kind:'research',payload:{questions:[{text:'質問',format:'free',required:true}],answerActions}}};
 const json=JSON.stringify(definition);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
 const ctx=await f.preflight('a','overwrite');expect(ctx.resolutions).toEqual(expect.arrayContaining([expect.objectContaining({itemKind:'mark',targetId:'target-mark'}),expect.objectContaining({itemKind:'reminder',targetId:'target-reminder'}),expect.objectContaining({itemKind:'notification_rule',targetId:'target-notice'})]));
 expect(await f.execute(ctx)).toMatchObject({status:'succeeded'});
 const row=f.raw.prepare("SELECT payload_json FROM broadcast_message_assets WHERE line_account_id='a'").get() as {payload_json:string};
 expect(JSON.parse(row.payload_json).answerActions.map((a:{config:Record<string,unknown>})=>a.config)).toEqual([{markId:'target-mark'},{reminderId:'target-reminder'},{notificationRuleId:'target-notice',notificationRuleVersion:1,message:'回答されました'}]);
});
test('リサーチの配布先の通知先が別店へ移ったら事前検査を取り直す', async () => {
 const f=await fixture('template');
 for(const [id,account] of [['source-notice','source'],['target-notice','a']]) f.raw.prepare("INSERT INTO notification_rules(id,name,line_account_id,event_type) VALUES (?,'回答通知',?,'manual')").run(id,account);
 const definition={...f.message,media:[],asset:{kind:'research',payload:{questions:[{text:'質問',format:'free',required:true}],answerActions:[{actionType:'notify_staff',config:{notificationRuleId:'source-notice',notificationRuleVersion:1,message:'回答されました'}}]}}};
 const json=JSON.stringify(definition);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
 const ctx=await f.preflight('a','overwrite');f.raw.exec("UPDATE notification_rules SET line_account_id='foreign' WHERE id='target-notice'");
 expect(await f.execute(ctx)).toMatchObject({status:'version_conflict'});expect(f.raw.prepare("SELECT id FROM broadcast_message_assets").all()).toEqual([]);
});
test('リサーチで指定したタグフォルダを店舗の同名フォルダへ付け替える', async () => {
  const f=await fixture('template');
  for(const [id,account] of [['source-folder','source'],['target-folder','a']]) f.raw.prepare("INSERT INTO folders(id,kind,name,account_id) VALUES (?,'tag','回答済み',?)").run(id,account);
  const definition={...f.message,media:[],asset:{kind:'research',payload:{questions:[{text:'質問',format:'free',required:true}],answerActions:[{actionType:'tag',config:{op:'add',folderId:'source-folder'}}]}}};
  const json=JSON.stringify(definition);f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json,await digest(json));
  const ctx=await f.preflight('a','overwrite');
  expect(ctx.resolutions).toEqual(expect.arrayContaining([expect.objectContaining({itemKind:'folder',targetId:'target-folder'})]));
  expect(await f.execute(ctx)).toMatchObject({status:'succeeded'});
  const row=f.raw.prepare("SELECT payload_json FROM broadcast_message_assets WHERE line_account_id='a'").get() as {payload_json:string};
  expect(JSON.parse(row.payload_json).answerActions[0].config.folderId).toBe('target-folder');
});

describe('押下のタグ・合計スコアを各店へ配る', () => {
  test.each(['card', 'carousel', 'card_asset', 'rich_asset', 'rich_text', 'question', 'coupon', 'research'] as const)('%s のタグを店のIDへ付け替え、点数を保存する', async place => {
    const f = place === 'rich_asset' || place === 'rich_text' ? await tapFixture('rich_message', place === 'rich_text' ? tapChoices.find(choice => choice.action === 'message')! : tapChoices[0]) : await fixture('template');
    f.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES ('source-tap-tag','予約に興味','source')");
    const extras = { tagIds: ['source-tap-tag'], scoreChange: 10 };
    const action = { type: 'uri', label: '予約', uri: 'https://example.test', tapExtras: extras };
    const template = { ...f.message.template, messageType: 'flex', messageContent: '{}' };
    let definition: Record<string, unknown> = { ...f.message, media: [], template };
    if (place === 'card') definition.card = { format: 'flex', title: '案内', body: '予約はこちら', buttons: [{ id: 'one', label: '予約', action: 'url', value: 'https://example.test', tapExtras: extras }] };
    if (place === 'carousel') definition.template = { ...template, messageType: 'carousel', messageContent: JSON.stringify([{ title: '案内', text: '予約はこちら', actions: [action] }]) };
    if (place === 'card_asset') definition.asset = { kind: 'card_message', payload: { cards: [{ title: '案内', description: '予約はこちら', actionType: 'uri', actionUrl: 'https://example.test', tapExtras: extras }], moreCard: false } };
    if (place === 'rich_asset' || place === 'rich_text') {
      const saved = f.raw.prepare("SELECT definition_json FROM hq_template_versions WHERE id='v'").get() as { definition_json: string };
      const rich = JSON.parse(saved.definition_json);
      rich.asset.payload.tapAreas[0].tapExtras = extras;
      definition = rich;
    }
    if (place === 'question') definition.template = { ...template, messageType: 'text', messageContent: '質問', questionJson: JSON.stringify({ text: '続けますか', tapMode: 'single', choices: [{ label: 'はい', behavior: 'none', addTagIds: extras.tagIds, scoreChange: extras.scoreChange }] }) };
    if (place === 'coupon') definition.asset = { kind: 'coupon', payload: { description: '割引', startsAt: '2026-01-01T00:00', endsAt: '2027-01-01T00:00', tapExtras: extras } };
    if (place === 'research') definition.asset = { kind: 'research', payload: { questions: [{ text: '続けますか', format: 'single', required: true, choices: ['はい'], choiceTapExtras: [extras] }] } };
    const json = JSON.stringify(definition);
    f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json, await digest(json));
    const context = await f.preflight();
    expect((await f.execute(context)).status).toBe('succeeded');
    const tag = f.raw.prepare("SELECT id,line_account_id FROM tags WHERE name='予約に興味' AND line_account_id='a'").get() as { id: string; line_account_id: string };
    expect(tag).toBeTruthy();
    expect(tag.id).not.toBe('source-tap-tag');
    const row = f.raw.prepare(place === 'question' ? "SELECT question_json AS content FROM templates WHERE line_account_id='a'" : place === 'card' || place === 'carousel' ? "SELECT message_content AS content FROM templates WHERE line_account_id='a'" : "SELECT payload_json AS content FROM broadcast_message_assets WHERE line_account_id='a'").get() as { content: string };
    expect(row.content).toContain(tag.id);
    expect(row.content).not.toContain('source-tap-tag');
    expect(row.content).toContain('"scoreChange":10');
    if (place === 'rich_text') expect(JSON.parse(row.content).tapAreas[0]).toMatchObject({ actionType: 'message', text: tapChoices.find(choice => choice.action === 'message')!.value });
    /* クーポンだけ、店でできたクーポンを配布の記録に残す（統括のクーポン一覧の数）。 */
    const recorded = f.raw.prepare("SELECT target_asset_id FROM hq_template_distribution_results WHERE target_account_id='a'").get() as { target_asset_id: string | null };
    const asset = f.raw.prepare("SELECT id FROM broadcast_message_assets WHERE line_account_id='a'").get() as { id: string } | undefined;
    expect(recorded.target_asset_id).toBe(place === 'coupon' ? asset!.id : null);
    expect(f.raw.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('統括から明示した情報欄の対応を配る', () => {
  async function mappedFixture() {
    const f = await fixture('template');
    f.raw.exec("INSERT INTO friend_fields(id,name,field_key,type,status,version) VALUES('source-field','情報','source_key','text','active',1),('target-field','情報','target_key','text','active',1); INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES('source-field','tenant','source','now'),('target-field','tenant','a','now')");
    const definition = { ...f.message, media: [], template: { ...f.message.template, messageType: 'text', messageContent: '{{field_ref:source-field:1:source_key}}' }, interpolationMappings: [{ kind: 'friend_field', sourceAccountId: 'source', sourceDefinitionId: 'source-field', sourceRevision: 1, sourceKey: 'source_key', targets: [{ accountId: 'a', definitionId: 'target-field', revision: 1, key: 'target_key' }] }] };
    const json = JSON.stringify(definition);
    f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json, await digest(json));
    return f;
  }
  test('本文と公開版の双方を配布先のIDへ変換し、元の定義JSONを保つ', async () => {
    const f = await mappedFixture();
    const context = await f.preflight();
    expect(await f.execute(context)).toMatchObject({ status: 'succeeded' });
    const row = f.raw.prepare("SELECT id,message_content FROM templates WHERE line_account_id='a'").get() as { id: string; message_content: string };
    expect(row.message_content).toBe('{{field_ref:target-field:1:target_key}}');
    expect(f.raw.prepare('SELECT message_content FROM template_versions WHERE template_id=?').get(row.id)).toMatchObject({ message_content: row.message_content });
    expect((f.raw.prepare("SELECT definition_json FROM hq_template_versions WHERE id='v'").get() as { definition_json: string }).definition_json).toContain('field_ref:source-field:1:source_key');
  });
  test('配布前に定義の版が進んだら、確認済みでも書き込まない', async () => {
    const f = await mappedFixture();
    const context = await f.preflight();
    f.raw.exec("UPDATE friend_fields SET version=2 WHERE id='target-field'");
    expect(await f.execute(context)).toMatchObject({ status: 'version_conflict' });
    expect(f.raw.prepare("SELECT COUNT(*) AS n FROM templates WHERE line_account_id='a'").get()).toEqual({ n: 0 });
  });
  test.each(['card_message', 'coupon', 'research'] as const)('%s の素材と公開版も配布先の定義IDに変換する', async kind => {
    const f = await mappedFixture();
    const row = f.raw.prepare("SELECT definition_json FROM hq_template_versions WHERE id='v'").get() as { definition_json: string };
    const token = '{{field_ref:source-field:1:source_key}}';
    const payload = kind === 'card_message' ? { cards: [{ title: '案内', description: token, actionType: 'message', actionText: '問い合わせ' }], moreCard: false }
      : kind === 'coupon' ? { description: token, startsAt: '2026-01-01T00:00', endsAt: '2027-01-01T00:00' }
      : { questions: [{ text: token, format: 'free', required: true }] };
    const json = JSON.stringify({ ...JSON.parse(row.definition_json), asset: { kind, payload } });
    f.raw.prepare("UPDATE hq_template_versions SET definition_json=?,content_hash=? WHERE id='v'").run(json, await digest(json));
    const context = await f.preflight();
    expect(await f.execute(context)).toMatchObject({ status: 'succeeded' });
    const asset = f.raw.prepare("SELECT id,payload_json FROM broadcast_message_assets WHERE line_account_id='a'").get() as { id: string; payload_json: string };
    expect(asset.payload_json).toContain('field_ref:target-field:1:target_key');
    expect(asset.payload_json).not.toContain('field_ref:source-field');
    expect((f.raw.prepare('SELECT payload_json FROM broadcast_asset_versions WHERE asset_id=?').get(asset.id) as { payload_json: string }).payload_json).toBe(asset.payload_json);
  });
});


test('画像の片付けが失敗しても次の処理で再試行し、使用中と他所有者は残す', async () => {
  const f = await fixture();
  const c = await f.preflight();
  const put = f.bucket.put.getMockImplementation()!;
  let writes = 0;
  f.bucket.put.mockImplementation(async (...args) => {
    if (++writes >= 2) throw new Error('write failed');
    return put(...args);
  });
  f.bucket.delete.mockRejectedValueOnce(new Error('delete failed'));
  expect(await f.execute(c)).toMatchObject({cleanupPending:true});
  expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='cleanup_pending'").get()).toEqual({n:1});
  const row = f.raw.prepare("SELECT object_key,owner_token FROM hq_template_owned_r2_keys WHERE state='cleanup_pending'").get() as {object_key:string;owner_token:string};
  f.raw.prepare("UPDATE media SET r2_key=? WHERE id='source-media'").run(row.object_key);
  await retryFailedOwnedImages(f.binding.db, f.bucket as unknown as R2Bucket);
  expect(f.objects.has(row.object_key)).toBe(true);
  f.raw.prepare("UPDATE media SET r2_key='media/source/original' WHERE id='source-media'").run();
  const object = f.objects.get(row.object_key)!;
  object.customMetadata = {...object.customMetadata,ownerToken:'another-owner'};
  await retryFailedOwnedImages(f.binding.db, f.bucket as unknown as R2Bucket);
  expect(f.objects.has(row.object_key)).toBe(true);
  object.customMetadata = {...object.customMetadata,ownerToken:row.owner_token};
  await retryFailedOwnedImages(f.binding.db, f.bucket as unknown as R2Bucket);
  expect(f.raw.prepare("SELECT COUNT(*) n FROM hq_template_owned_r2_keys WHERE state='cleanup_pending'").get()).toEqual({n:0});
  const calls = f.bucket.delete.mock.calls.length;
  await retryFailedOwnedImages(f.binding.db, f.bucket as unknown as R2Bucket);
  expect(f.bucket.delete).toHaveBeenCalledTimes(calls);
});
