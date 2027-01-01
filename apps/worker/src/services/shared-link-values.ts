import { listInterpolations, parseInterpolationDefinitionReference } from '@line-crm/shared';
import { unresolvedInterpolationNames } from './interpolation-resolution.js';
import { renderMessageContent, type BroadcastRenderContext } from './render-message.js';

/** 差し込みを全部埋めた文字。人ごとに違う値や、今は決まらない値が残る時は null。 */
export type SharedLinkResolver = (text: string, property?: string) => string | null;

/** 誰に送っても同じ値だけで埋まるリンクを、計測にする前に埋める。 */
export function sharedLinkResolver(context: BroadcastRenderContext): SharedLinkResolver {
  return (text, property = '') => {
    // カードの行き先に使えない参照は埋めず、後の配置の検査で止める。
    if (property && listInterpolations(text).some((name) => parseInterpolationDefinitionReference(name) !== null)) return null;
    if (unresolvedInterpolationNames(text, context).length > 0) return null;
    const filled = renderMessageContent(text, context, property);
    // 値の中の記号を、後の差し込みで読み直させない。
    return filled.includes('{{') ? null : filled;
  };
}
