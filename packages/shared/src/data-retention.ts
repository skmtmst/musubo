import spec from './data-retention.json';

/**
 * 顧客データの保存期間（★36-2 / 退会後の保存）。
 *
 * 公開サイトの案内文と削除処理が別々の数字を持つと、案内と実際の運用がずれる。
 * そのため日数は data-retention.json だけに書き、
 * - TypeScript 側（Worker・DB）はこのファイル経由で読む
 * - pnpmワークスペース外の sites/musubo は同じ JSON を直接読む
 * という形で1か所に固定する。
 */
export const DATA_RETENTION_DAYS: number = spec.dataRetentionDays;

/** 保存期間をミリ秒で表したもの。削除期限の計算に使う。 */
export const DATA_RETENTION_MS = DATA_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** 保存起点からの期限を返す。不明な起点は削除日を案内しない。期限の瞬間までは保存する。 */
export function tenantDataRetentionDeadline(anchor: string | null): string | null {
  if (!anchor || !/(?:Z|[+-]\d{2}:\d{2})$/.test(anchor)) return null;
  const instant = Date.parse(anchor) + DATA_RETENTION_MS;
  if (!Number.isFinite(instant)) return null;
  return new Date(instant + 9 * 60 * 60 * 1000).toISOString().replace('Z', '+09:00');
}
