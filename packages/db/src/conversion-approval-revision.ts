import { logger } from '@line-crm/shared/server';

/** 版列の有無に応じて照合し、列情報は毎回取得する。 */
export async function hasConversionApprovalRevision(db: D1Database): Promise<boolean> {
  const columns = await db.prepare('PRAGMA table_info(conversion_events)').all<{ name: string }>();
  const available = columns.results.some(column => column.name === 'approval_revision');
  if (!available) logger.warn('conversion_approval_revision_unavailable');
  return available;
}

/**
 * 判断した時刻を書く式。値には、今の時刻を2回渡す。
 * この時刻は判断の版として、マイル・知らせ・付与の鍵に使う。同じミリ秒の判断や時計の戻りで
 * 前の版と重ならないよう、前の時刻以前になる時は、前の時刻の1ミリ秒後にする。
 */
export const DECIDED_AT_SQL = `CASE WHEN julianday(approved_at) >= julianday(?)
  THEN strftime('%Y-%m-%dT%H:%M:%f', approved_at, '+9 hours', '+0.001 seconds') || '+09:00' ELSE ? END`;
