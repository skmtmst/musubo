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
