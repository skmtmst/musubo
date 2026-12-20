import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { emptyLayout } from '@line-crm/shared';
import { applyFormLayoutEffects } from '../../features/forms/form-layout-effects.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import type { HqTemplateAuthority } from './contract.js';
import { distributeTemplate, preflightDistribution, saveTemplate } from './distribution.js';
import { distributeFriendAttribute, preflightFriendAttribute } from './friend-attribute-distribution.js';
import { parseFormTemplateDefinition } from './form.js';

let fixture: SqliteD1;
const authority: HqTemplateAuthority = {
  tenantId: 'tenant-a',
  actorId: 'owner',
  role: 'owner',
  readOnly: false,
  accountScoped: false,
};
const foreignAuthority: HqTemplateAuthority = {
  ...authority,
  tenantId: 'tenant-b',
};

beforeEach(() => {
  fixture = createTestD1({ foreignKeys: true });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('real transport forbidden'); }));
  fixture.raw.exec("INSERT INTO tenants(id,name) VALUES ('tenant-a','統括A'),('tenant-b','統括B')");
  for (const [id, tenant] of [['store-a', 'tenant-a'], ['store-b', 'tenant-a'], ['foreign-store', 'tenant-b']] as const) {
    fixture.raw
      .prepare("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id,liff_id) VALUES (?,?,?,'fixture','fixture',?,?)")
      .run(id, `店舗_${id}`, `ch_${id}`, tenant, `liff_${id}`);
  }
});

afterEach(() => {
  fixture.raw.close();
  vi.unstubAllGlobals();
});

async function createHqFriendField(
  auth: HqTemplateAuthority,
  field: {
    name: string;
    fieldKey: string;
    type?: string;
    options?: string[];
    ecIsMaster?: boolean;
    folders?: Array<{ id: string; name: string; parentId: string | null; color: string | null }>;
    folderId?: string | null;
  },
) {
  return saveTemplate(fixture.db, auth, {
    type: 'friend_field',
    name: field.name,
    requestId: crypto.randomUUID(),
    definition: {
      schemaVersion: 1,
      field: {
        name: field.name,
        fieldKey: field.fieldKey,
        type: field.type ?? 'text',
        ...(field.options ? { options: field.options } : {}),
        ecIsMaster: field.ecIsMaster ?? false,
        ...(field.ecIsMaster ? { ecFieldPath: 'customer.code' } : {}),
        folderId: field.folderId ?? null,
      },
      folders: field.folders ?? [],
    },
  });
}

describe('統括回答フォームの友だち情報欄保存先の配布と回答保存', () => {
  test('統括の友だち情報欄を保存先に選んだフォームを複数店舗へ配ると、各店舗の項目へ解決され回答が保存される', async () => {
    const petField = await createHqFriendField(authority, {
      name: '愛犬のお名前',
      fieldKey: 'pet_name',
      type: 'text',
      folderId: 'pet-folder',
      folders: [{ id: 'pet-folder', name: 'ペット情報', parentId: null, color: '#2563eb' }],
    });
    const purposeField = await createHqFriendField(authority, {
      name: 'ご来店の目的',
      fieldKey: 'visit_purpose',
      type: 'select',
      options: ['トリミング', 'ご相談'],
    });

    const layout = emptyLayout();
    layout.sections[0]!.blocks = [
      {
        id: 'q-pet',
        kind: 'input',
        type: 'text',
        name: 'pet_answer',
        label: '愛犬のお名前を教えてください',
        required: true,
        destinations: { friendFieldIds: [`field_ref:${petField.template.id}`] },
      },
      {
        id: 'q-purpose',
        kind: 'input',
        type: 'radio',
        name: 'purpose_answer',
        label: 'ご来店の目的は？',
        choiceMode: 'friendField',
        choiceFriendFieldId: `field_ref:${purposeField.template.id}`,
        choices: [
          { id: 'c1', label: 'トリミング' },
          { id: 'c2', label: 'ご相談' },
        ],
      },
    ];

    const formTemplate = await saveTemplate(fixture.db, authority, {
      type: 'form',
      name: '初回カウンセリング票',
      requestId: crypto.randomUUID(),
      definition: {
        schemaVersion: 1,
        form: {
          name: '初回カウンセリング票',
          description: '事前入力',
          fields: [
            { name: 'pet_answer', label: '愛犬のお名前を教えてください', type: 'text', required: true },
            { name: 'purpose_answer', label: 'ご来店の目的は？', type: 'radio', options: ['トリミング', 'ご相談'] },
          ],
          layout,
          on_submit_tag_id: null,
          on_submit_scenario_id: null,
          save_to_metadata: true,
        },
      },
    });

    const preflight = await preflightDistribution(fixture.db, authority, formTemplate.template.id, ['store-a', 'store-b']);
    const distributed = await distributeTemplate(
      fixture.db,
      authority,
      formTemplate.template.id,
      preflight.preflightId,
      preflight.stores.flatMap((store) =>
        store.items.map((item) => ({ accountId: store.accountId, sourceId: item.sourceId, mode: 'create' as const })),
      ),
    );
    expect(distributed.status).toBe('completed');
    expect(distributed.stores.every((store) => store.status === 'succeeded')).toBe(true);

    for (const [accountId, petName, purpose] of [
      ['store-a', 'ポチ', 'トリミング'],
      ['store-b', 'モモ', 'ご相談'],
    ] as const) {
      const storeForm = fixture.raw
        .prepare('SELECT f.id, f.layout, f.fields FROM forms f JOIN form_accounts fa ON fa.form_id = f.id WHERE fa.line_account_id = ?')
        .get(accountId) as { id: string; layout: string; fields: string };
      expect(storeForm.layout).not.toContain('field_ref:');
      expect(storeForm.fields).not.toContain('field_ref:');

      const storeLayout = JSON.parse(storeForm.layout);
      const resolvedPetFieldId = storeLayout.sections[0].blocks[0].destinations.friendFieldIds[0] as string;
      const resolvedPurposeFieldId = storeLayout.sections[0].blocks[1].choiceFriendFieldId as string;

      const scopedFields = fixture.raw
        .prepare(
          `SELECT f.id, f.name, f.field_key, f.folder_id
           FROM friend_fields f
           JOIN friend_field_scopes s ON s.field_id = f.id
           WHERE s.tenant_id = 'tenant-a' AND s.line_account_id = ?`,
        )
        .all(accountId) as Array<{ id: string; name: string; field_key: string; folder_id: string | null }>;
      expect(scopedFields.map((row) => row.id)).toContain(resolvedPetFieldId);
      expect(scopedFields.map((row) => row.id)).toContain(resolvedPurposeFieldId);
      const petRow = scopedFields.find((row) => row.id === resolvedPetFieldId)!;
      expect(petRow.folder_id).not.toBeNull();

      const friendId = `friend-${accountId}`;
      insertFriend(fixture.raw, friendId, { line_account_id: accountId });
      const effectResult = await applyFormLayoutEffects({
        db: fixture.db,
        layout: storeLayout,
        friendId,
        formId: storeForm.id,
        answers: { pet_answer: petName, purpose_answer: purpose },
      });
      expect(effectResult.failedEffects).toEqual([]);

      const savedPet = fixture.raw
        .prepare('SELECT value FROM friend_field_values WHERE friend_id = ? AND field_id = ?')
        .get(friendId, resolvedPetFieldId) as { value: string };
      expect(savedPet).toEqual({ value: petName });

      const savedPurpose = fixture.raw
        .prepare('SELECT value FROM friend_field_values WHERE friend_id = ? AND field_id = ?')
        .get(friendId, resolvedPurposeFieldId) as { value: string };
      expect(savedPurpose.value).toBeTruthy();
    }
    expect(fixture.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('先に配布済みの友だち情報欄（別名追加された店舗を含む）がある場合は新規作成せず既存の店舗項目へ結び付ける', async () => {
    const petField = await createHqFriendField(authority, {
      name: '愛犬のお名前',
      fieldKey: 'pet_name',
      type: 'text',
    });

    const fieldPreflight = await preflightFriendAttribute(fixture.db, authority, petField.template.id, ['store-a', 'store-b']);
    const fieldResult = await distributeFriendAttribute(
      fixture.db,
      authority,
      petField.template.id,
      fieldPreflight.preflightId,
      fieldPreflight.stores.flatMap((store) =>
        store.items.map((item) => ({
          accountId: store.accountId,
          sourceId: item.sourceId,
          mode: item.allowedModes.includes('create') ? ('create' as const) : ('alias' as const),
        })),
      ),
    );
    expect(fieldResult.status).toBe('completed');

    const beforeFieldIds = (
      fixture.raw
        .prepare("SELECT s.line_account_id, f.id FROM friend_fields f JOIN friend_field_scopes s ON s.field_id = f.id WHERE s.tenant_id = 'tenant-a' AND s.line_account_id IN ('store-a', 'store-b')")
        .all() as Array<{ line_account_id: string; id: string }>
    );
    expect(beforeFieldIds).toHaveLength(2);

    const layout = emptyLayout();
    layout.sections[0]!.blocks = [
      {
        id: 'q-pet',
        kind: 'input',
        type: 'text',
        name: 'pet_answer',
        label: '愛犬のお名前',
        destinations: { friendFieldIds: [`field_ref:${petField.template.id}`] },
      },
    ];
    const formTemplate = await saveTemplate(fixture.db, authority, {
      type: 'form',
      name: '既存情報欄への連携フォーム',
      requestId: crypto.randomUUID(),
      definition: {
        schemaVersion: 1,
        form: {
          name: '既存情報欄への連携フォーム',
          description: null,
          fields: [{ name: 'pet_answer', label: '愛犬のお名前', type: 'text' }],
          layout,
          on_submit_tag_id: null,
          on_submit_scenario_id: null,
          save_to_metadata: true,
        },
      },
    });

    const preflight = await preflightDistribution(fixture.db, authority, formTemplate.template.id, ['store-a', 'store-b']);
    const distributed = await distributeTemplate(
      fixture.db,
      authority,
      formTemplate.template.id,
      preflight.preflightId,
      preflight.stores.flatMap((store) =>
        store.items.map((item) => ({ accountId: store.accountId, sourceId: item.sourceId, mode: 'create' as const })),
      ),
    );
    expect(distributed.status).toBe('completed');

    const afterFieldIds = (
      fixture.raw
        .prepare("SELECT s.line_account_id, f.id FROM friend_fields f JOIN friend_field_scopes s ON s.field_id = f.id WHERE s.tenant_id = 'tenant-a' AND s.line_account_id IN ('store-a', 'store-b')")
        .all() as Array<{ line_account_id: string; id: string }>
    );
    expect(afterFieldIds).toHaveLength(2);

    for (const { line_account_id: accountId, id: expectedFieldId } of beforeFieldIds) {
      const storeForm = fixture.raw
        .prepare('SELECT f.layout FROM forms f JOIN form_accounts fa ON fa.form_id = f.id WHERE fa.line_account_id = ?')
        .get(accountId) as { layout: string };
      const parsedLayout = JSON.parse(storeForm.layout);
      expect(parsedLayout.sections[0].blocks[0].destinations.friendFieldIds).toEqual([expectedFieldId]);
    }
  });

  test('店に同型の別名欄が1つだけある場合は流用せず新規作成し、field_keyと種類が同じ時だけ再利用し、同key異種は別keyで新規作成する', async () => {
    // store-a: 同じ文字型だが別名・別 key の欄「メモ」が1つだけある（ここへ保存してはいけない）
    fixture.raw
      .prepare(
        "INSERT INTO friend_fields(id,name,field_key,type,status,ec_is_master) VALUES ('store-a-memo','メモ','memo','text','active',0)",
      )
      .run();
    fixture.raw
      .prepare(
        "INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES ('store-a-memo','tenant-a','store-a','2026-12-15T00:00:00Z')",
      )
      .run();
    insertFriend(fixture.raw, 'friend-store-a', { line_account_id: 'store-a' });
    fixture.raw
      .prepare(
        "INSERT INTO friend_field_values(friend_id,field_id,value,updated_by) VALUES ('friend-store-a','store-a-memo','既存メモ','staff')",
      )
      .run();

    // store-b: field_key と種類が一致する欄、同 key 異種の欄、表示名だけ同じで key が違う欄を用意する
    fixture.raw
      .prepare(
        "INSERT INTO friend_fields(id,name,field_key,type,status,ec_is_master) VALUES ('store-b-same-key','わんちゃん区分','pet_tag','text','active',0),('store-b-diff-type','ペット管理番号','pet_name','number','active',0),('store-b-same-name-diff-key','備考欄','custom_note_key','textarea','active',0)",
      )
      .run();
    fixture.raw
      .prepare(
        "INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES ('store-b-same-key','tenant-a','store-b','2026-12-15T00:00:00Z'),('store-b-diff-type','tenant-a','store-b','2026-12-15T00:00:00Z'),('store-b-same-name-diff-key','tenant-a','store-b','2026-12-15T00:00:00Z')",
      )
      .run();
    insertFriend(fixture.raw, 'friend-store-b', { line_account_id: 'store-b' });

    const petNameField = await createHqFriendField(authority, {
      name: '愛犬のお名前',
      fieldKey: 'pet_name',
      type: 'text',
    });
    const petTagField = await createHqFriendField(authority, {
      name: 'ペット区分',
      fieldKey: 'pet_tag',
      type: 'text',
    });
    const noteField = await createHqFriendField(authority, {
      name: '備考欄',
      fieldKey: 'hq_note',
      type: 'textarea',
    });

    const layout = emptyLayout();
    layout.sections[0]!.blocks = [
      {
        id: 'q-pet-name',
        kind: 'input',
        type: 'text',
        name: 'pet_name_answer',
        label: '愛犬のお名前',
        destinations: { friendFieldIds: [`field_ref:${petNameField.template.id}`] },
      },
      {
        id: 'q-pet-tag',
        kind: 'input',
        type: 'text',
        name: 'pet_tag_answer',
        label: 'ペット区分',
        destinations: { friendFieldIds: [`field_ref:${petTagField.template.id}`] },
      },
      {
        id: 'q-note',
        kind: 'input',
        type: 'textarea',
        name: 'note_answer',
        label: '備考欄',
        destinations: { friendFieldIds: [`field_ref:${noteField.template.id}`] },
      },
    ];

    const formTemplate = await saveTemplate(fixture.db, authority, {
      type: 'form',
      name: '店舗項目解決の確認フォーム',
      requestId: crypto.randomUUID(),
      definition: {
        schemaVersion: 1,
        form: {
          name: '店舗項目解決の確認フォーム',
          description: null,
          fields: [
            { name: 'pet_name_answer', label: '愛犬のお名前', type: 'text' },
            { name: 'pet_tag_answer', label: 'ペット区分', type: 'text' },
            { name: 'note_answer', label: '備考欄', type: 'textarea' },
          ],
          layout,
          on_submit_tag_id: null,
          on_submit_scenario_id: null,
          save_to_metadata: true,
        },
      },
    });

    const preflight = await preflightDistribution(fixture.db, authority, formTemplate.template.id, ['store-a', 'store-b']);
    const distributed = await distributeTemplate(
      fixture.db,
      authority,
      formTemplate.template.id,
      preflight.preflightId,
      preflight.stores.flatMap((store) =>
        store.items.map((item) => ({ accountId: store.accountId, sourceId: item.sourceId, mode: 'create' as const })),
      ),
    );
    expect(distributed.status).toBe('completed');
    expect(distributed.stores.every((store) => store.status === 'succeeded')).toBe(true);

    // 1. store-a: 「メモ」には結び付かず、新しく作られた欄へ保存され、「メモ」の既存値は保たれる
    const storeAForm = fixture.raw
      .prepare("SELECT f.id, f.layout FROM forms f JOIN form_accounts fa ON fa.form_id = f.id WHERE fa.line_account_id = 'store-a'")
      .get() as { id: string; layout: string };
    const storeALayout = JSON.parse(storeAForm.layout);
    const storeAPetNameFieldId = storeALayout.sections[0].blocks[0].destinations.friendFieldIds[0] as string;
    const storeAPetTagFieldId = storeALayout.sections[0].blocks[1].destinations.friendFieldIds[0] as string;
    expect(storeAPetNameFieldId).not.toBe('store-a-memo');
    expect(storeAPetTagFieldId).not.toBe('store-a-memo');

    const storeACreatedPetName = fixture.raw
      .prepare('SELECT name, field_key, type FROM friend_fields WHERE id = ?')
      .get(storeAPetNameFieldId) as { name: string; field_key: string; type: string };
    expect(storeACreatedPetName).toEqual({
      name: '愛犬のお名前',
      field_key: 'pet_name_2',
      type: 'text',
    });

    const effectA = await applyFormLayoutEffects({
      db: fixture.db,
      layout: storeALayout,
      friendId: 'friend-store-a',
      formId: storeAForm.id,
      answers: { pet_name_answer: 'コタロウ', pet_tag_answer: '小型犬' },
    });
    expect(effectA.failedEffects).toEqual([]);
    expect(
      fixture.raw
        .prepare("SELECT value FROM friend_field_values WHERE friend_id = 'friend-store-a' AND field_id = 'store-a-memo'")
        .get(),
    ).toEqual({ value: '既存メモ' });
    expect(
      fixture.raw
        .prepare("SELECT value FROM friend_field_values WHERE friend_id = 'friend-store-a' AND field_id = ?")
        .get(storeAPetNameFieldId),
    ).toEqual({ value: 'コタロウ' });

    // 2. store-b: field_key と種類が同じ store-b-same-key は再利用され、
    // 種類が違う store-b-diff-type（pet_name / number）は上書きも流用もせず別 key で新規作成される
    const storeBForm = fixture.raw
      .prepare("SELECT f.id, f.layout FROM forms f JOIN form_accounts fa ON fa.form_id = f.id WHERE fa.line_account_id = 'store-b'")
      .get() as { id: string; layout: string };
    const storeBLayout = JSON.parse(storeBForm.layout);
    const storeBPetNameFieldId = storeBLayout.sections[0].blocks[0].destinations.friendFieldIds[0] as string;
    const storeBPetTagFieldId = storeBLayout.sections[0].blocks[1].destinations.friendFieldIds[0] as string;
    const storeBNoteFieldId = storeBLayout.sections[0].blocks[2].destinations.friendFieldIds[0] as string;

    expect(storeBPetTagFieldId).toBe('store-b-same-key');
    expect(storeBPetNameFieldId).not.toBe('store-b-diff-type');
    expect(storeBNoteFieldId).not.toBe('store-b-same-name-diff-key');

    expect(
      fixture.raw
        .prepare("SELECT name, field_key, type FROM friend_fields WHERE id = 'store-b-diff-type'")
        .get(),
    ).toEqual({ name: 'ペット管理番号', field_key: 'pet_name', type: 'number' });

    const storeBCreatedPetName = fixture.raw
      .prepare('SELECT name, field_key, type FROM friend_fields WHERE id = ?')
      .get(storeBPetNameFieldId) as { name: string; field_key: string; type: string };
    expect(storeBCreatedPetName).toEqual({
      name: '愛犬のお名前',
      field_key: 'pet_name_3',
      type: 'text',
    });

    const effectB = await applyFormLayoutEffects({
      db: fixture.db,
      layout: storeBLayout,
      friendId: 'friend-store-b',
      formId: storeBForm.id,
      answers: { pet_name_answer: 'ハナ', pet_tag_answer: '中型犬' },
    });
    expect(effectB.failedEffects).toEqual([]);
    expect(
      fixture.raw
        .prepare("SELECT value FROM friend_field_values WHERE friend_id = 'friend-store-b' AND field_id = 'store-b-same-key'")
        .get(),
    ).toEqual({ value: '中型犬' });
    expect(
      fixture.raw
        .prepare("SELECT value FROM friend_field_values WHERE friend_id = 'friend-store-b' AND field_id = ?")
        .get(storeBPetNameFieldId),
    ).toEqual({ value: 'ハナ' });
    expect(
      fixture.raw
        .prepare("SELECT value FROM friend_field_values WHERE friend_id = 'friend-store-b' AND field_id = 'store-b-diff-type'")
        .get(),
    ).toBeUndefined();
  });

  test('自動採番されたf_付きの差し込み名を持つ統括欄でも配布先で整合し、20件の連番を使い切った場合はf_形式へ退避する', async () => {
    const autoNamedField = await createHqFriendField(authority, {
      name: '日本語だけの項目',
      fieldKey: 'f_ab12cd',
      type: 'text',
    });
    const exhaustedField = await createHqFriendField(authority, {
      name: '連番上限の確認項目',
      fieldKey: 'exhausted_key',
      type: 'text',
    });

    for (let n = 1; n <= 20; n += 1) {
      const occupiedKey = n === 1 ? 'exhausted_key' : `exhausted_key_${n}`;
      fixture.raw
        .prepare("INSERT INTO friend_fields(id,name,field_key,type,status,ec_is_master) VALUES (?,?,'" + occupiedKey + "','text','active',0)")
        .run(`occupied-${n}`, `使用済み_${n}`);
    }

    const layout = emptyLayout();
    layout.sections[0]!.blocks = [
      {
        id: 'q-auto',
        kind: 'input',
        type: 'text',
        name: 'auto_answer',
        label: '日本語だけの項目',
        destinations: { friendFieldIds: [`field_ref:${autoNamedField.template.id}`] },
      },
      {
        id: 'q-exhausted',
        kind: 'input',
        type: 'text',
        name: 'exhausted_answer',
        label: '連番上限の確認項目',
        destinations: { friendFieldIds: [`field_ref:${exhaustedField.template.id}`] },
      },
    ];

    const formTemplate = await saveTemplate(fixture.db, authority, {
      type: 'form',
      name: '自動採番キー整合の確認フォーム',
      requestId: crypto.randomUUID(),
      definition: {
        schemaVersion: 1,
        form: {
          name: '自動採番キー整合の確認フォーム',
          description: null,
          fields: [
            { name: 'auto_answer', label: '日本語だけの項目', type: 'text' },
            { name: 'exhausted_answer', label: '連番上限の確認項目', type: 'text' },
          ],
          layout,
          on_submit_tag_id: null,
          on_submit_scenario_id: null,
          save_to_metadata: true,
        },
      },
    });

    const preflight = await preflightDistribution(fixture.db, authority, formTemplate.template.id, ['store-a', 'store-b']);
    const distributed = await distributeTemplate(
      fixture.db,
      authority,
      formTemplate.template.id,
      preflight.preflightId,
      preflight.stores.flatMap((store) =>
        store.items.map((item) => ({ accountId: store.accountId, sourceId: item.sourceId, mode: 'create' as const })),
      ),
    );
    expect(distributed.status).toBe('completed');
    expect(distributed.stores.every((store) => store.status === 'succeeded')).toBe(true);

    const storeAForm = fixture.raw
      .prepare("SELECT f.layout FROM forms f JOIN form_accounts fa ON fa.form_id = f.id WHERE fa.line_account_id = 'store-a'")
      .get() as { layout: string };
    const storeBForm = fixture.raw
      .prepare("SELECT f.layout FROM forms f JOIN form_accounts fa ON fa.form_id = f.id WHERE fa.line_account_id = 'store-b'")
      .get() as { layout: string };
    const storeABlocks = JSON.parse(storeAForm.layout).sections[0].blocks;
    const storeBBlocks = JSON.parse(storeBForm.layout).sections[0].blocks;

    const keyOf = (fieldId: string) =>
      (fixture.raw.prepare('SELECT field_key FROM friend_fields WHERE id = ?').get(fieldId) as { field_key: string }).field_key;

    expect(keyOf(storeABlocks[0].destinations.friendFieldIds[0])).toBe('f_ab12cd');
    expect(keyOf(storeBBlocks[0].destinations.friendFieldIds[0])).toBe('f_ab12cd_2');
    expect(keyOf(storeABlocks[1].destinations.friendFieldIds[0])).toMatch(/^f_[a-z0-9]{6}$/);
    expect(keyOf(storeBBlocks[1].destinations.friendFieldIds[0])).toMatch(/^f_[a-z0-9]{6}$/);
  });

  test('別テナント・未存在・EC正・生の店舗項目IDは保存または配布前確認で安全に拒む', async () => {
    const foreignField = await createHqFriendField(foreignAuthority, {
      name: '他社項目',
      fieldKey: 'foreign_field',
    });
    const ecField = await createHqFriendField(authority, {
      name: 'EC顧客番号',
      fieldKey: 'ec_code',
      ecIsMaster: true,
    });

    const layoutWith = (ref: string) => {
      const layout = emptyLayout();
      layout.sections[0]!.blocks = [
        { id: 'q1', kind: 'input', type: 'text', name: 'q1', label: '質問', destinations: { friendFieldIds: [ref] } },
      ];
      return {
        schemaVersion: 1,
        form: {
          name: '検査用フォーム',
          description: null,
          fields: [{ name: 'q1', label: '質問', type: 'text' }],
          layout,
          on_submit_tag_id: null,
          on_submit_scenario_id: null,
          save_to_metadata: true,
        },
      };
    };

    expect(() =>
      parseFormTemplateDefinition({
        templateVersionId: 'v',
        definitionJson: JSON.stringify(layoutWith('raw-store-field')),
      }),
    ).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED_REFERENCE' }));

    await expect(
      saveTemplate(fixture.db, authority, {
        type: 'form',
        name: '他社参照フォーム',
        requestId: crypto.randomUUID(),
        definition: layoutWith(`field_ref:${foreignField.template.id}`),
      }),
    ).rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });

    await expect(
      saveTemplate(fixture.db, authority, {
        type: 'form',
        name: '未存在参照フォーム',
        requestId: crypto.randomUUID(),
        definition: layoutWith('field_ref:missing_field_template'),
      }),
    ).rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });

    await expect(
      saveTemplate(fixture.db, authority, {
        type: 'form',
        name: 'EC正参照フォーム',
        requestId: crypto.randomUUID(),
        definition: layoutWith(`field_ref:${ecField.template.id}`),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_DEFINITION' });
  });
});
