/** 統括の対応は表示名やキーから推測せず、確認した定義IDと版を保存する。 */
export interface InterpolationDefinitionTarget {
  accountId: string;
  definitionId: string;
  revision: number;
  key: string;
}
export interface HqInterpolationMapping {
  kind: 'friend_field' | 'common_var';
  sourceAccountId: string;
  sourceDefinitionId: string;
  sourceRevision: number;
  sourceKey: string;
  targets: InterpolationDefinitionTarget[];
}
export interface InterpolationDefinitionReference {
  kind: HqInterpolationMapping['kind'];
  definitionId: string;
  revision: number;
  key: string;
}
export function parseInterpolationDefinitionReference(name: string): InterpolationDefinitionReference | null {
  const match = /^(field_ref|var_ref):([A-Za-z0-9_-]{1,128}):([1-9][0-9]*):([a-z][a-z0-9_]*)$/.exec(name);
  if (!match || !Number.isSafeInteger(Number(match[3]))) return null;
  return {kind: match[1] === 'field_ref' ? 'friend_field' : 'common_var', definitionId: match[2], revision: Number(match[3]), key: match[4]};
}
export function interpolationDefinitionToken(ref: InterpolationDefinitionReference): string {
  const name = `${ref.kind === 'friend_field' ? 'field_ref' : 'var_ref'}:${ref.definitionId}:${ref.revision}:${ref.key}`;
  if (!parseInterpolationDefinitionReference(name)) throw new Error('invalid_definition_reference');
  return `{{${name}}}`;
}
export function parseHqInterpolationMappings(value: unknown): HqInterpolationMapping[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw new Error('invalid_interpolation_mapping');
  const own = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
  const rows = value.map(row => {
    if (!own(row) || Object.keys(row).some(k => !['kind','sourceAccountId','sourceDefinitionId','sourceRevision','sourceKey','targets'].includes(k)) || !['friend_field','common_var'].includes(String(row.kind)) || !id(row.sourceAccountId) || !id(row.sourceDefinitionId) || typeof row.sourceRevision !== 'number' || !Array.isArray(row.targets) || row.targets.length > 100) throw new Error('invalid_interpolation_mapping');
    const kind = row.kind as HqInterpolationMapping['kind'];
    if (!parseInterpolationDefinitionReference(`${kind === 'friend_field' ? 'field_ref' : 'var_ref'}:${row.sourceDefinitionId}:${row.sourceRevision}:${row.sourceKey}`)) throw new Error('invalid_interpolation_mapping');
    const targets = row.targets.map(target => {
      if (!own(target) || Object.keys(target).some(k => !['accountId','definitionId','revision','key'].includes(k)) || !id(target.accountId) || !id(target.definitionId) || typeof target.revision !== 'number' || !parseInterpolationDefinitionReference(`${kind === 'friend_field' ? 'field_ref' : 'var_ref'}:${target.definitionId}:${target.revision}:${target.key}`)) throw new Error('invalid_interpolation_mapping');
      return target as unknown as InterpolationDefinitionTarget;
    });
    if (new Set(targets.map(t => t.accountId)).size !== targets.length) throw new Error('invalid_interpolation_mapping');
    return {...row, kind, targets} as unknown as HqInterpolationMapping;
  });
  if (new Set(rows.map(r => `${r.kind}:${r.sourceDefinitionId}`)).size !== rows.length) throw new Error('invalid_interpolation_mapping');
  return rows;
}
