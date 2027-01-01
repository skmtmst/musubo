import { listInterpolations, parseInterpolationDefinitionReference } from '@line-crm/shared';
import { unresolvedInterpolationNames } from './interpolation-resolution.js';
import { renderMessageContent, type BroadcastRenderContext } from './render-message.js';

/** 差し込みを全部埋めた文字。値の中に札が残ることがあるので、使う側は後の差し込みで読み直させない。人ごとに違う値や、今は決まらない値が残る時は null。 */
export type SharedLinkResolver = (text: string, property?: string) => string | null;

/** 誰に送っても同じ値だけで埋まるリンクを、計測にする前に埋める。 */
export function sharedLinkResolver(context: BroadcastRenderContext): SharedLinkResolver {
  return (text, property = '') => {
    // カードの行き先に使えない参照は埋めず、後の配置の検査で止める。
    if (property && listInterpolations(text).some((name) => parseInterpolationDefinitionReference(name) !== null)) return null;
    if (unresolvedInterpolationNames(text, context).length > 0) return null;
    return renderMessageContent(text, context, property);
  };
}

/** 1人ずつ届ける案内でも、誰に送っても同じ値だけで埋まるリンクを見分ける。予約の内容は共通情報と同じ書き方でも人ごとの値。 */
export function friendSharedLinkResolver(
  extra: { vars?: Record<string, string>; reservationAliases?: Record<string, string>; accountName?: string | null; liffId?: string | null },
  deliveredAt: Date,
): SharedLinkResolver {
  const personal = new Set(Object.keys(extra.reservationAliases ?? {}));
  const vars = Object.fromEntries(Object.entries(extra.vars ?? {}).filter(([key]) => !personal.has(key)));
  return sharedLinkResolver({ accountName: extra.accountName, liffId: extra.liffId, vars, deliveredAt });
}
