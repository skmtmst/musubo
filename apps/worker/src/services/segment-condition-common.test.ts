import { DEFAULT_TENANT_ID, type SegmentCondition } from '@line-crm/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { validateConditionReferences } from './segment-condition-owner.js';

/*
 * 全店共通（店が付いていない）の条件の検査。
 * 実在する項目を使う保存は、店や保管の別を問わず通す。存在しない項目と別の統括の項目だけを断る。
 */
const OTHER_TENANT = 'tenant-other';
let testDb: SqliteD1;
const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);

const rules = {
  tag: (id: string) => ({ type: 'tag_not_exists', value: id }),
  support_mark: (id: string) => ({ type: 'support_mark', value: { markIds: [id], exclude: true } }),
  friend_field: (id: string) => ({ type: 'friend_field', value: { fieldId: id, op: 'not_exists' } }),
  scenario: (id: string) => ({ type: 'scenario_subscribed', value: id }),
  form: (id: string) => ({ type: 'form_answered', value: id }),
  broadcast: (id: string) => ({ type: 'broadcast_link_clicked', value: { broadcastId: id } }),
};
const check = (kind: keyof typeof rules, id: string) => validateConditionReferences(testDb.db, null,
  { operator: 'AND', rules: [], groups: [{ operator: 'OR', rules: [rules[kind](id)] }] } as unknown as SegmentCondition);

beforeEach(() => {
  testDb = createTestD1({ loginPolicy: 'off' });
  for (const id of [DEFAULT_TENANT_ID, OTHER_TENANT]) run('INSERT OR IGNORE INTO tenants (id, name) VALUES (?, ?)', id, id);
  for (const [id, tenant] of [['store', DEFAULT_TENANT_ID], ['legacy', null], ['outside', OTHER_TENANT]]) {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active) VALUES (?, ?, ?, 't', 's', ?, 1)`, id, id, id, tenant);
  }
  for (const account of ['store', 'legacy', 'outside', null]) {
    const id = account ?? 'common', tenant = account === 'outside' ? OTHER_TENANT : DEFAULT_TENANT_ID;
    run(`INSERT INTO tags (id, name, color, line_account_id, normalized_name) VALUES (?, ?, '#00aa00', ?, ?)`, id, id, account, id);
    run(`INSERT INTO support_marks (id, name, color, archived_at) VALUES (?, ?, '#444444', '2026-09-10')`, id, id);
    run(`INSERT INTO support_mark_scopes (mark_id, tenant_id, line_account_id, created_at) VALUES (?, ?, ?, '2026-09-01')`, id, tenant, account);
    run(`INSERT INTO friend_fields (id, name, field_key, type, status) VALUES (?, ?, ?, 'text', 'archived')`, id, id, id);
    run(`INSERT INTO friend_field_scopes (field_id, tenant_id, line_account_id, created_at) VALUES (?, ?, ?, '2026-09-01')`, id, tenant, account);
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES (?, ?, 'manual', ?, 0)`, id, id, account);
    run(`INSERT INTO forms (id, name) VALUES (?, ?)`, id, id);
    if (account) run('INSERT INTO form_accounts (form_id, line_account_id) VALUES (?, ?)', id, account);
    run(`INSERT INTO broadcasts (id, title, message_type, message_content, line_account_id) VALUES (?, ?, 'text', 'r', ?)`, id, id, account);
  }
});

describe.each(Object.keys(rules) as Array<keyof typeof rules>)('全店共通の条件：%s', (kind) => {
  it.each(['store', 'legacy', 'common'])('実在する項目（%s）は、保管済みでも通す', async (id) => {
    expect(await check(kind, id)).toEqual({ ok: true });
  });
  it('存在しない項目と、別の統括の項目は断る', async () => {
    expect(await check(kind, 'gone')).toMatchObject({ ok: false, kind, reason: 'missing', ids: ['gone'] });
    expect(await check(kind, 'outside')).toMatchObject({ ok: false, kind, reason: 'cross_account', ids: ['outside'] });
  });
});
