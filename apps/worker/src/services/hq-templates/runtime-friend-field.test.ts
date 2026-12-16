import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createTestD1, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import { inspectFormTemplate, inspectFormTemplateReferences, parseFormTemplateDefinition } from './form.js';
import { executeFormStore } from './runtime.js';
import type { HqTemplateAdapterContext, HqTemplateAuthority } from './contract.js';

let fixture: SqliteD1;
const authority: HqTemplateAuthority = { tenantId: 'tenant', actorId: 'owner', role: 'owner', readOnly: false, accountScoped: false };
const block = (id: string, fields: string[]) => ({ id, kind: 'input', name: id, label: id, type: 'text', destinations: { friendFieldIds: fields } });
const formDefinition = (fields: string[][]) => ({ schemaVersion: 1, form: { name: 'アンケート', description: null, fields: [], layout: { version: 2, header: [], sections: [{ id: 'page', name: '質問', blocks: fields.map((ids, i) => block(`q${i}`, ids)) }] }, on_submit_tag_id: null, on_submit_scenario_id: null } });
const fieldDefinition = (name: string, fieldKey: string, folders: unknown[] = [], folderId?: string) => ({ schemaVersion: 1, field: { name, fieldKey, type: 'text', ...(folderId ? { folderId } : {}) }, folders });
const count = (sql: string) => (fixture.raw.prepare(sql).get() as { n: number }).n;
type Mode = 'create' | 'overwrite' | 'alias';

function useForm(fields: string[][]) {
  fixture.raw.prepare("UPDATE hq_template_versions SET definition_json=? WHERE id='version'").run(JSON.stringify(formDefinition(fields)));
}
function addHqField(id: string, definition: unknown, tenant = 'tenant') {
  fixture.raw.prepare("INSERT INTO hq_templates(id,tenant_id,template_type,friend_attribute_type,name) VALUES (?,?,'tag','friend_field',?)").run(id, tenant, id);
  fixture.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES (?,?,?,1,?,'fixture')").run(`${id}-v1`, tenant, id, JSON.stringify(definition));
  fixture.raw.prepare("UPDATE hq_templates SET current_version_id=? WHERE id=?").run(`${id}-v1`, id);
}
function addStoreField(id: string, account: string | null, name: string, key: string, type = 'text') {
  fixture.raw.prepare("INSERT INTO friend_fields(id,name,field_key,type) VALUES (?,?,?,?)").run(id, name, key, type);
  fixture.raw.prepare("INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES (?,'tenant',?,'2026-01-01')").run(id, account);
}
async function preflight(account: string, choose: (item: { allowedModes: readonly Mode[]; duplicate: boolean }) => Mode = item => item.allowedModes[0], reserved?: Set<string>) {
  const version = fixture.raw.prepare("SELECT definition_json FROM hq_template_versions WHERE id='version'").get() as { definition_json: string };
  const input = { templateVersionId: 'version', definitionJson: version.definition_json };
  const info = await inspectFormTemplate(fixture.db, authority, account, input);
  const references = await inspectFormTemplateReferences(fixture.db, authority, account, input, info.snapshot, reserved);
  const id = `preflight-${account}`;
  fixture.raw.prepare("INSERT INTO hq_template_preflights(id,tenant_id,template_id,template_version_id,target_account_id,distribution_mode,idempotency_fingerprint,snapshot_token,status,created_by,expires_at) VALUES (?,'tenant','template','version',?,'create','run',?,'ready','owner','2099-01-01T00:00:00.000Z')").run(id, account, info.snapshotToken);
  const insert = fixture.raw.prepare("INSERT INTO hq_template_preflight_resolutions(preflight_id,tenant_id,template_id,template_version_id,target_account_id,idempotency_fingerprint,snapshot_token,source_id,item_kind,resolution_mode,target_id,expected_revision) VALUES (?,'tenant','template','version',?,'run',?,?,?,?,?,?)");
  insert.run(id, account, info.snapshotToken, 'form', 'form', 'create', null, null);
  for (const reference of references) insert.run(id, account, info.snapshotToken, reference.sourceId, reference.itemKind, choose(reference) === 'create' || !reference.targetId ? 'create' : 'overwrite', reference.targetId, reference.expectedRevision);
  const context: HqTemplateAdapterContext = { tenantId: 'tenant', targetAccountId: account, preflightId: id, idempotencyFingerprint: 'run', snapshotToken: info.snapshotToken, mode: 'create', resolutions: [{ sourceId: 'form', itemKind: 'form', mode: 'create' }, ...references.map(reference => ({ sourceId: reference.sourceId, itemKind: reference.itemKind, mode: choose(reference), targetId: reference.targetId ?? undefined, expectedRevision: reference.expectedRevision ?? undefined }))] };
  return { context, references };
}
const run = (context: HqTemplateAdapterContext) => executeFormStore({ db: fixture.db, authority, templateId: 'template', runId: 'run', context });
const savedFieldIds = (account: string) => {
  const row = fixture.raw.prepare("SELECT f.layout FROM forms f JOIN form_accounts fa ON fa.form_id=f.id WHERE fa.line_account_id=?").get(account) as { layout: string };
  return (JSON.parse(row.layout).sections[0].blocks as { destinations?: { friendFieldIds?: string[] } }[]).map(b => b.destinations?.friendFieldIds ?? []);
};

beforeEach(() => {
  fixture = createTestD1({ foreignKeys: true });
  fixture.raw.exec("INSERT INTO tenants(id,name) VALUES ('tenant','Tenant'),('other','Other')");
  for (const id of ['a', 'b']) fixture.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id,liff_id) VALUES (?,?,?,'fixture','fixture','tenant',?)").run(id, id, id, `liff-${id}`);
  fixture.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES ('template','tenant','form','アンケート')");
  fixture.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES ('version','tenant','template',1,?,'fixture')").run(JSON.stringify(formDefinition([])));
  fixture.raw.exec("UPDATE hq_templates SET current_version_id='version' WHERE id='template'");
  addHqField('hq-pet', fieldDefinition('ペットの名前', 'pet_name'));
});
afterEach(() => fixture.raw.close());

describe('統括の回答フォームで、統括の友だち情報欄を答えの保存先にする', () => {
  test('ひな形は統括の情報欄の ID を保存先に持てる。店ごとの ID を入れる別の鍵は今までどおり拒む', () => {
    expect(parseFormTemplateDefinition({ templateVersionId: 'v', definitionJson: JSON.stringify(formDefinition([['hq-pet']])) }).form.layout).not.toBeNull();
    const withChoice = formDefinition([]);
    (withChoice.form.layout.sections[0].blocks as unknown[]).push({ id: 'c', kind: 'input', name: 'c', label: 'c', type: 'radio', choiceMode: 'friendField', choiceFriendFieldId: 'store-field', choices: [{ id: 'o', label: 'o' }] });
    expect(() => parseFormTemplateDefinition({ templateVersionId: 'v', definitionJson: JSON.stringify(withChoice) })).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED_REFERENCE' }));
  });

  test('情報欄が無い店には、フォームと一緒に作り、保存先を店の項目に置き換える', async () => {
    useForm([['hq-pet']]);
    const { context, references } = await preflight('a');
    expect(references).toEqual([expect.objectContaining({ sourceId: 'friend_field:hq-pet', itemKind: 'friend_field', name: 'ペットの名前', duplicate: false, allowedModes: ['create', 'alias'] })]);
    expect(await run(context)).toEqual({ status: 'succeeded', reused: false });
    const field = fixture.raw.prepare("SELECT f.id,f.name,f.field_key FROM friend_fields f JOIN friend_field_scopes s ON s.field_id=f.id WHERE s.line_account_id='a'").get() as { id: string; name: string; field_key: string };
    expect(field).toMatchObject({ name: 'ペットの名前', field_key: 'pet_name' });
    expect(savedFieldIds('a')).toEqual([[field.id]]);
    expect(JSON.stringify(fixture.raw.prepare("SELECT fields,layout FROM forms").get())).not.toContain('hq-pet');
    expect(fixture.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('同じ名前の項目がある店は、上書きで既存の項目を保存先にする（新しく作らない）', async () => {
    useForm([['hq-pet']]);
    addStoreField('store-pet', 'a', 'ペットの名前', 'pet_name');
    const { context, references } = await preflight('a', () => 'overwrite');
    expect(references[0]).toMatchObject({ targetId: 'store-pet', duplicate: true, allowedModes: ['overwrite', 'alias'] });
    expect((await run(context)).status).toBe('succeeded');
    expect(count("SELECT COUNT(*) n FROM friend_field_scopes WHERE line_account_id='a'")).toBe(1);
    expect(savedFieldIds('a')).toEqual([['store-pet']]);
  });

  test('別名を選ぶと、名前と差し込み名をずらして作る', async () => {
    useForm([['hq-pet']]);
    addStoreField('store-pet', 'a', 'ペットの名前', 'pet_name');
    const { context } = await preflight('a', () => 'alias');
    expect((await run(context)).status).toBe('succeeded');
    const created = fixture.raw.prepare("SELECT id,name,field_key FROM friend_fields WHERE field_key='pet_name_2'").get() as { id: string; name: string; field_key: string };
    expect(created).toMatchObject({ name: 'ペットの名前 (2)', field_key: 'pet_name_2' });
    expect(savedFieldIds('a')).toEqual([[created.id]]);
  });

  test('種類が違う同名の項目には上書きを出さず、飛ばすも出さない', async () => {
    useForm([['hq-pet']]);
    addStoreField('store-pet', 'a', 'ペットの名前', 'pet_name', 'number');
    const { references } = await preflight('a');
    expect(references[0]).toMatchObject({ duplicate: true, allowedModes: ['alias'] });
  });

  test('2つの店へ配るとき、同じ差し込み名を2店で新しく作らない（2店目は別名だけ）', async () => {
    useForm([['hq-pet']]);
    const reserved = new Set<string>();
    const first = await preflight('a', undefined, reserved);
    const second = await preflight('b', undefined, reserved);
    expect(first.references[0].allowedModes).toEqual(['create', 'alias']);
    expect(second.references[0]).toMatchObject({ duplicate: true, allowedModes: ['alias'] });
    expect((await run(first.context)).status).toBe('succeeded');
    expect((await run(second.context)).status).toBe('succeeded');
    expect(fixture.raw.prepare("SELECT field_key FROM friend_fields WHERE field_key LIKE 'pet%' ORDER BY field_key").all()).toEqual([{ field_key: 'pet_name' }, { field_key: 'pet_name_2' }]);
  });

  test('同じフォームの2つの情報欄が同じフォルダを使っても、フォルダは1つだけ作る', async () => {
    const folders = [{ id: 'hq-folder', name: 'ペット', parentId: null }];
    fixture.raw.prepare("UPDATE hq_template_versions SET definition_json=? WHERE id='hq-pet-v1'").run(JSON.stringify(fieldDefinition('ペットの名前', 'pet_name', folders, 'hq-folder')));
    addHqField('hq-kind', fieldDefinition('ペットの種類', 'pet_kind', folders, 'hq-folder'));
    useForm([['hq-pet'], ['hq-kind']]);
    const { context } = await preflight('a');
    expect((await run(context)).status).toBe('succeeded');
    expect(count("SELECT COUNT(*) n FROM folders WHERE kind='friend_field' AND account_id='a'")).toBe(1);
    expect(count("SELECT COUNT(DISTINCT folder_id) n FROM friend_fields WHERE folder_id IS NOT NULL")).toBe(1);
    expect(savedFieldIds('a').every(ids => ids.length === 1)).toBe(true);
  });

  test('確かめた後に統括の情報欄の版が変わったら、何も書かずに止める', async () => {
    useForm([['hq-pet']]);
    const { context } = await preflight('a');
    fixture.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES ('hq-pet-v2','tenant','hq-pet',2,?,'fixture')").run(JSON.stringify(fieldDefinition('ペットのお名前', 'pet_name')));
    fixture.raw.exec("UPDATE hq_templates SET current_version_id='hq-pet-v2' WHERE id='hq-pet'");
    expect((await run(context)).status).not.toBe('succeeded');
    expect(count('SELECT COUNT(*) n FROM forms')).toBe(0);
    expect(count("SELECT COUNT(*) n FROM friend_field_scopes WHERE line_account_id='a'")).toBe(0);
  });

  test('別のテナントや保管した情報欄、店の項目の ID は配れない', async () => {
    addHqField('hq-other', fieldDefinition('ほか', 'other_key'), 'other');
    useForm([['hq-other']]);
    await expect(preflight('a')).rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });
    fixture.raw.exec("UPDATE hq_templates SET archived_at='2026-01-01' WHERE id='hq-pet'");
    useForm([['hq-pet']]);
    await expect(preflight('a')).rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });
    addStoreField('store-pet', 'a', 'ペットの名前', 'pet_name');
    useForm([['store-pet']]);
    await expect(preflight('a')).rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });
  });
});
