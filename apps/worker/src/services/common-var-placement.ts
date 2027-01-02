import { commonVarRawValue } from '@line-crm/shared';

const MACHINE_PROPERTY = /(?:uri|url)$/i;
const MACHINE_PROPERTIES = new Set(['desktop', 'data', 'initial', 'min', 'max', 'richMenuAliasId']);
const isMachineProperty = (property: string) => MACHINE_PROPERTY.test(property) || MACHINE_PROPERTIES.has(property);

/** リッチメッセージの value は、送る文字の時だけお客さまに見える。 */
export function messagePropertyName(owner: object, key: string): string {
  const actionType = (owner as Record<string, unknown>).actionType;
  return key === 'value' && typeof actionType === 'string' && actionType !== 'message' ? 'data' : key;
}

// 日本語はリンクのパスやクエリにも入るので、区切りとはみなさない。
const LINK_BREAK = /[\s"<>\\。「」『』【】]/;
const LINK_START = /(?<![a-z0-9])(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}[/?#]|(?:tel|sms):[!-~]*$)/i;
const BRACKETS = [['（', '）'], ['［', '］'], ['〈', '〉'], ['《', '》'], ['〔', '〕'], ['(', ')'], ['[', ']']] as const;

/** 文字の終わりが、リンクの途中かどうか。迷う所は途中とみなし、リンクの中身を変えない。 */
export function endsInsideLink(text: string): boolean {
  const last = text.split(LINK_BREAK).at(-1) ?? '';
  const start = last.search(LINK_START);
  if (start < 0) return false;
  const link = last.slice(start);
  // リンクの外で開いた括弧が閉じていれば、リンクはそこで終わっている。
  return BRACKETS.every(([open, close]) => link.split(close).length <= link.split(open).length);
}

/** 差し込む所の直前が、リンクの途中かどうか。手前の差し込みは、リンクを開く値だけ中身を見て、ほかはリンクの一部とみなす。 */
function continuesLink(before: string, vars: Record<string, string>): boolean {
  const opened = before.replaceAll('\\/', '/').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, name: string, offset: number, source: string) => {
    const key = /^(?:var\.|var_ref:[A-Za-z0-9_-]+:[1-9][0-9]*:)([a-z][a-z0-9_]*)$/.exec(name)?.[1];
    if (key) return endsInsideLink(vars[key] ?? '') ? vars[key] : 'x';
    // 共通情報でない差し込みは中身が分からない。すぐ後ろに ?名前= が続けばリンクとみなす。
    const opensLink = name.startsWith('auth_url:') || /^\?[^\s=?]+=/.test(source.slice(offset + match.length));
    return opensLink ? 'https://x' : 'x';
  });
  return endsInsideLink(opened);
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
