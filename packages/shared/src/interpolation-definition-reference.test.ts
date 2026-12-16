import { expect, it } from 'vitest';
import { parseHqInterpolationMappings, parseInterpolationDefinitionReference } from './interpolation-definition-reference.js';
import { isBroadcastWideInterpolation, isPerRecipientInterpolation, isSupportedInterpolation } from './interpolation.js';

const row = { kind: 'friend_field', sourceAccountId: 'a', sourceDefinitionId: 'source', sourceRevision: 1, sourceKey: 'key', targets: [{ accountId: 'b', definitionId: 'target', revision: 2, key: 'other_key' }] };
it('対応なしの旧JSONと、有効な明示対応を扱う', () => {
  expect(parseHqInterpolationMappings(undefined)).toEqual([]);
  expect(parseHqInterpolationMappings([row])).toEqual([row]);
});
it.each([
  { ...row, sourceRevision: '1' }, { ...row, sourceRevision: 0 },
  { ...row, sourceDefinitionId: '../other' }, { ...row, extra: true },
  { ...row, targets: [row.targets[0], row.targets[0]] },
  { ...row, targets: [{ ...row.targets[0], revision: '2' }] },
])('不正な定義・版・重複先を受け入れない %#', bad => {
  expect(() => parseHqInterpolationMappings([bad])).toThrow();
});
it('安定した参照も、本人別と配信共通の分類を保つ', () => {
  expect(isPerRecipientInterpolation('field_ref:source:1:key')).toBe(true);
  expect(isBroadcastWideInterpolation('var_ref:source:1:key')).toBe(true);
  expect(isSupportedInterpolation('var_ref:source:1:key')).toBe(true);
  expect(parseInterpolationDefinitionReference('field_ref:source:0:key')).toBeNull();
});
