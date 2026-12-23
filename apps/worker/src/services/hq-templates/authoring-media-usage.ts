import { findMediaKeyUsage } from '../../features/media/media-usage-scan/index.js';
import { HqTemplateError } from './tag.js';

/**
 * 統括で上げた画像が、どこからも使われていないことを確かめる。使用中・確認できない時は例外にする。
 *
 * 照合はキーの固有部分（内容の hash か UUID）を含むかどうかで見る。本文の中に JSON の文字列として
 * 入った URL や、幅を付けずに書くイメージマップの baseUrl も拾える。余分に当たった時は残す側に倒れる。
 * LIKE は使わない（D1 は50バイトを超える模様を断るため）。
 */
export async function assertHqImageUnused(db: D1Database, tenantId: string, key: string): Promise<void> {
  const token = key.slice(`hq-templates/${tenantId}/uploads/`.length).split('/')[0]!.replace(/\.[A-Za-z0-9]+$/, '');
  // 空なら判定できない。形の誤りは deleteHqImage が断る。
  if (!token) return;
  // 履歴を含む保存済みの版・配布の前の確認・統括の配信が参照するファイルは保持する。
  const hq = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM hq_template_versions WHERE tenant_id=? AND instr(definition_json,?)>0)
      OR EXISTS(SELECT 1 FROM hq_template_preflights WHERE tenant_id=? AND instr(text_override,?)>0)
      OR EXISTS(SELECT 1 FROM hq_broadcast_runs WHERE tenant_id=? AND instr(input_json,?)>0) AS used`)
    .bind(tenantId, token, tenantId, token, tenantId, token).first<{ used: number }>();
  if (hq?.used === 1) throw new HqTemplateError('MEDIA_IN_USE', 409);
  const shops = await findMediaKeyUsage(db, token);
  if (shops.used) throw new HqTemplateError('MEDIA_IN_USE', 409);
  if (hq?.used !== 0 || !shops.complete) throw new HqTemplateError('MEDIA_USAGE_UNVERIFIED', 409);
}
