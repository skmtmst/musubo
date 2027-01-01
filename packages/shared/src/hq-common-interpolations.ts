import { BASIC_FRIEND_FIELDS } from './fixed-friend-fields.js';
import type { InterpolationCandidate } from './interpolation-catalog.js';
import { parseInterpolationDefinitionReference } from './interpolation-definition-reference.js';

type Common = Pick<InterpolationCandidate, 'token' | 'label' | 'category' | 'type' | 'example'>;

/**
 * 統括で、配る先のお店を選ぶ前から使える差し込み。
 * 各店が送る時に、その店・その人の値へ置き換える記法だけを置く（店ごとの定義IDを含む記法は置かない）。
 * 置き換わることは worker の hq-common-interpolations.test.ts が1つずつ確かめる。
 */
export const HQ_COMMON_INTERPOLATIONS: readonly Common[] = [
  { token: '{{name}}', label: 'LINEの表示名', category: 'name', type: 'text', example: '見本のお客さま' },
  ...BASIC_FRIEND_FIELDS.map((field): Common => ({
    token: `{{field.fixed_${field.key}}}`, label: field.label, category: 'friend_field', type: field.type === 'date' ? 'date' : 'text', example: '見本の情報',
  })),
  { token: '{{account.name}}', label: '店名', category: 'store', type: 'text', example: '見本の店' },
  { token: '{{var.store_phone}}', label: '店の電話番号', category: 'store', type: 'text', example: '見本の電話番号' },
  { token: '{{var.reservation_url}}', label: '予約ページ', category: 'store', type: 'url', example: '見本の予約ページ' },
  { token: '{{date:md_w}}', label: '配信日：月日と曜日', category: 'date', type: 'date', example: '1月1日(金)' },
  { token: '{{date:ymd_w}}', label: '配信日：年月日と曜日', category: 'date', type: 'date', example: '2027年1月1日(金)' },
  { token: '{{date:md}}', label: '配信日：月日', category: 'date', type: 'date', example: '1月1日' },
  { token: '{{date:ymd}}', label: '配信日：年月日', category: 'date', type: 'date', example: '2027年1月1日' },
  { token: '{{date:slash_md_w}}', label: '配信日：月日と曜日（スラッシュ）', category: 'date', type: 'date', example: '1/1(金)' },
  { token: '{{date:slash_ymd_w}}', label: '配信日：年月日と曜日（スラッシュ）', category: 'date', type: 'date', example: '2027/1/1(金)' },
  { token: '{{date:slash_md}}', label: '配信日：月日（スラッシュ）', category: 'date', type: 'date', example: '1/1' },
  { token: '{{date:slash_ymd}}', label: '配信日：年月日（スラッシュ）', category: 'date', type: 'date', example: '2027/1/1' },
];

const COMMON_TOKENS = new Set(HQ_COMMON_INTERPOLATIONS.map(item => item.token));

/** ある店の定義を指す記法を、同じ意味の「どの店でも使える記法」へ読み替える。読み替えられなければ null。 */
export function hqCommonInterpolationToken(token: string): string | null {
  const name = token.replace(/^\{\{\s*|\s*\}\}$/g, '');
  const reference = parseInterpolationDefinitionReference(name);
  const common = `{{${reference ? `${reference.kind === 'friend_field' ? 'field' : 'var'}.${reference.key}` : name}}}`;
  return COMMON_TOKENS.has(common) ? common : null;
}
