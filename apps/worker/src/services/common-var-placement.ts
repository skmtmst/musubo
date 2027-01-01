import { commonVarRawValue } from '@line-crm/shared';

const MACHINE_PROPERTY = /(?:uri|url)$/i;
const MACHINE_PROPERTIES = new Set(['desktop', 'data', 'initial', 'min', 'max', 'richMenuAliasId']);
const isMachineProperty = (property: string) => MACHINE_PROPERTY.test(property) || MACHINE_PROPERTIES.has(property);

/** リッチメッセージの value は、送る文字の時だけお客さまに見える。 */
export function messagePropertyName(owner: object, key: string): string {
  const actionType = (owner as Record<string, unknown>).actionType;
  return key === 'value' && typeof actionType === 'string' && actionType !== 'message' ? 'data' : key;
}

// 空白・引用符・山括弧・バックスラッシュ・日本語で、リンクは終わる。
const OPEN_LINK = /(?:[a-z][a-z0-9+.-]*:\/\/|(?:tel|mailto|sms):)[!#-;=?-[\]-~]*$/i;

/** 差し込む所の直前が、リンクの途中かどうか。手前の差し込みは、リンクを開く値だけ中身を見て、ほかはリンクの一部とみなす。 */
function continuesLink(before: string, vars: Record<string, string>): boolean {
  const opened = before.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, name: string) => {
    const key = /^(?:var\.|var_ref:[A-Za-z0-9_-]+:[1-9][0-9]*:)([a-z][a-z0-9_]*)$/.exec(name)?.[1];
    const value = key ? vars[key] ?? '' : '';
    return OPEN_LINK.test(value) ? value : 'x';
  });
  return OPEN_LINK.test(opened);
}

/**
 * 差し込む場所に合う共通情報の値。お客さまが読む所は見せる文字、
 * リンク・ボタンの値・日時の初期値など機械が読む所は保存した値にする。
 */
export function commonVarValueAt(
  vars: Record<string, string>,
  varKey: string,
  content: string,
  offset: number,
  property = '',
): string | undefined {
  const shown = vars[varKey];
  const raw = commonVarRawValue(vars, varKey);
  if (raw === shown) return shown;
  const before = content.slice(0, offset);
  const jsonProperty = /"([A-Za-z]+)"\s*:\s*"(?:[^"\\]|\\.)*$/.exec(before)?.[1] ?? '';
  return isMachineProperty(property) || isMachineProperty(jsonProperty) || continuesLink(before, vars) ? raw : shown;
}
