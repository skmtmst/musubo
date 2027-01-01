/** 保存した共通情報の値を、お客さまに見せる文字にする。形の違う値とほかの種別は、その文字のまま返す。 */
export function commonVarCustomerText(type: string | undefined, value: string): string {
  if (type === 'boolean') return value === 'true' ? 'はい' : value === 'false' ? 'いいえ' : value;
  if (type !== 'date' && type !== 'datetime') return value;
  const match = (type === 'date' ? /^(\d{4})-(\d{2})-(\d{2})$/ : /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/).exec(value);
  if (!match) return value;
  // UTCとして読み戻し、暦に無い日時だけを見分ける。見せる文字は保存した文字から作り、時差を掛けない。
  const [, year, month, day, time] = match;
  const at = new Date(`${year}-${month}-${day}T${time ?? '00:00'}:00.000Z`);
  if (Number.isNaN(at.getTime()) || !at.toISOString().startsWith(value)) return value;
  return `${year}年${Number(month)}月${Number(day)}日${time ? ` ${time}` : ''}`;
}

/** 見せる文字と違う時だけ、保存した値を同じ記録に添えるための名前。差し込み名には使えない文字を含む。 */
export function commonVarRawKey(varKey: string): string {
  return `raw:${varKey}`;
}

/** リンクや機械が読む所に入れる値。見せる文字が別の値で上書きされている時は、上書きした値を返す。 */
export function commonVarRawValue(values: Record<string, string>, varKey: string): string | undefined {
  const shown = values[varKey];
  const raw = values[commonVarRawKey(varKey)];
  const paired = raw !== undefined
    && ['boolean', 'date', 'datetime'].some((type) => commonVarCustomerText(type, raw) === shown);
  return paired ? raw : shown;
}
