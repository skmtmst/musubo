/** 識別子の値だけを分け、金額などの非公開値を応答の中身から検査する。 */
export function responseValues(text: string): string {
  return JSON.stringify(JSON.parse(text), (key, value: unknown) =>
    /(?:^id$|_id$|Id$)/.test(key) && typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
      ? '[identifier]' : value);
}
