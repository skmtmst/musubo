import { describe, expect, it } from 'vitest';
import { usageFromRow } from './media-reference-guard.js';
import { PUBLIC_REFERENCE_KEPT_KEYS, publicReference } from './media-reference-public.js';
import { MEDIA_REFERENCE_SOURCES } from './media-reference-sources.js';

/*
 * ほかのアカウントの使用先は、種類と件数のほかに何も返さない。
 *
 * 確かめる一覧（MEDIA_REFERENCE_SOURCES）の全部の登録元について、ほかのアカウント・
 * ほかの店・どこにも付いていない行を作り、返す口と同じ publicReference を通して、
 * 残してよい項目のほかが全部 null になることを確かめる。登録元を足すと自動でここを通る。
 */

const VIEWER = { accountId: 'acc-1', tenantId: 'tenant-1' };
const CHECKED_AT = '2026-12-23T22:00:00.000+09:00';

const OTHER_ROWS = [
  ['ほかのアカウント', { ref_id: 'secret-id', name: '秘密の名前', account_id: 'acc-2', account_ids: null }],
  ['ほかのアカウントとの共有', { ref_id: 'secret-id', name: '秘密の名前', account_id: null, account_ids: '["acc-2"]' }],
  ['ほかの店', { ref_id: 'secret-id', name: '秘密の名前', account_id: '@tenant:tenant-2', account_ids: null }],
  ['どこにも付いていない', { ref_id: 'secret-id', name: '秘密の名前', account_id: null, account_ids: '[]' }],
] as const;

describe('ほかのアカウントの使用先を返す時の項目', () => {
  const cases = MEDIA_REFERENCE_SOURCES.flatMap((source, index) => OTHER_ROWS
    .filter(([label]) => !(label === 'どこにも付いていない' && source.global === true))
    .map(([label, row]) => [`${index}:${source.table}（${label}）`, source, row] as const));

  it.each(cases)('%s は種類・状態のほかを全部 null にする', (_label, source, row) => {
    const usage = usageFromRow(source, row, VIEWER);
    expect(usage.state).toBe('unavailable');
    const shown = publicReference({
      kind: usage.refKind, refKind: usage.refKind, refId: usage.refId, name: usage.name, href: usage.href,
      state: usage.state, scannedAt: '2026-01-01T00:00:00.000', reference: { mode: 'pinned', versionNo: 3 },
    }, CHECKED_AT);
    for (const [key, value] of Object.entries(shown)) {
      if (key === 'scannedAt') expect(value).toBe(CHECKED_AT);
      else if (PUBLIC_REFERENCE_KEPT_KEYS.has(key)) expect(value, key).not.toBeNull();
      else expect(value, key).toBeNull();
    }
    expect(JSON.stringify(shown)).not.toContain('secret-id');
    expect(JSON.stringify(shown)).not.toContain('秘密の名前');
  });

  it('自分のアカウントの使用先はそのまま返す（対照）', () => {
    const source = MEDIA_REFERENCE_SOURCES.find(row => row.table === 'staff')!;
    const usage = usageFromRow(source, { ref_id: 'stf-1', name: '山田', account_id: 'acc-1', account_ids: null }, VIEWER);
    const row = { kind: usage.refKind, refId: usage.refId, name: usage.name, href: usage.href, state: usage.state, scannedAt: CHECKED_AT };
    expect(publicReference(row, CHECKED_AT)).toEqual(row);
    expect(row).toMatchObject({ state: 'available', name: '山田', refId: 'stf-1' });
  });

  it('残してよい項目は、相手を特定できない種類・状態・確かめた時刻・差し替えの可否だけ', () => {
    expect([...PUBLIC_REFERENCE_KEPT_KEYS].sort()).toEqual(['blocker', 'kind', 'reason', 'refKind', 'replaceable', 'scannedAt', 'state']);
  });
});
