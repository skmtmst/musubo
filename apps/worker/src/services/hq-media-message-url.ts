import { StampError } from './visit-stamps.js';

export const HQ_MEDIA_PREVIEW_NOT_DELIVERABLE_MESSAGE = '統括メディアの見本URLは配信できません。統括で公開した画像を選んでください';

/** 認証付き見本は管理画面専用。LINE用の本文・定義へそのまま保存しない。 */
export class HqMediaMessageUrlError extends StampError {
  constructor(message = HQ_MEDIA_PREVIEW_NOT_DELIVERABLE_MESSAGE) { super(message, 422); }
}
const candidates = /(?:https?:\/\/[^\s"<>\\]*?)?\/api\/hq\/media\/[^\s"<>\\]*/gi;
export function hqMediaPreviewUrls(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (item:unknown) => {
    if (typeof item === 'string') {
      // messageContent / flexJson / definitionJson の JSON 内のエスケープも読む。
      try { const parsed:unknown = JSON.parse(item); if (parsed !== item) { visit(parsed); return; } } catch { /* plain text */ }
      for (const match of item.matchAll(candidates)) found.add(match[0]);
      // URL自体のpercent encodingで管理画面の境界を回避させない。
      try { const url = new URL(item, 'https://preview.invalid'); if (/^\/api\/hq\/media\//i.test(decodeURIComponent(url.pathname))) found.add(item); } catch { /* ordinary text */ }
    } else if (Array.isArray(item)) item.forEach(visit);
    else if (item && typeof item === 'object') Object.values(item).forEach(visit);
  };
  visit(value); return [...found];
}
export function assertNoHqMediaPreview(value: unknown): void {
  if (hqMediaPreviewUrls(value).length) throw new HqMediaMessageUrlError();
}
export function replaceHqMediaPreviewUrls<T>(value:T, replacements:Map<string,string>):T {
  const visit = (item:unknown):unknown => {
    if (typeof item === 'string') {
      let result=item; for (const [source,target] of replacements) result=result.split(source).join(target);
      // escaped JSON (including nested serialized JSON) is rebuilt only when changed.
      if (result===item) try {const parsed:unknown=JSON.parse(item);if(parsed!==item){const changed=visit(parsed);if(JSON.stringify(changed)!==JSON.stringify(parsed))return JSON.stringify(changed);}} catch { /* plain text */ }
      return result;
    }
    if(Array.isArray(item))return item.map(visit);
    if(item&&typeof item==='object')return Object.fromEntries(Object.entries(item).map(([k,v])=>[k,visit(v)]));
    return item;
  };
  return visit(value) as T;
}
