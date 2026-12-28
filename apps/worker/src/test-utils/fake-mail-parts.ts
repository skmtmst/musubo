/** 試験用のメールを、1段の multipart として分ける。 */
const split = (raw: string): string[] | null => {
  const boundary = /boundary=(\w+)/.exec(raw.split('\r\n\r\n')[0]!)?.[1];
  return boundary ? raw.split(`--${boundary}`).slice(1, -1).map((part) => part.replace(/^\r\n|\r\n$/g, '')) : null;
};
const head = (part: string) => part.slice(0, part.indexOf('\r\n\r\n') + 4);
const body = (part: string) => part.slice(part.indexOf('\r\n\r\n') + 4);
const row = (part: string) => {
  const [type = 'text', subtype = 'plain'] = (/content-type: ([\w-]+\/[\w.+-]+)/i.exec(head(part))?.[1] ?? 'text/plain').split('/');
  return `("${type}" "${subtype}" NIL NIL NIL "BASE64" ${new TextEncoder().encode(body(part)).byteLength})`;
};

export const bodyStructure = (raw: string): string => { const parts = split(raw); return parts ? `(${parts.map(row).join('')} "MIXED")` : row(raw); };
export const section = (raw: string, number: number, mime: boolean): string => { const part = split(raw)?.[number - 1] ?? raw; return mime ? head(part) : body(part); };
export function searchMails(mails: Array<{ uid: number; raw: string }>, query: string): number[] {
  const wanted = /"(.+)"$/.exec(query)![1]!;
  const line = query.startsWith('HEADER') ? 'message-id' : 'from';
  return mails.filter((mail) => head(mail.raw).split('\r\n').some((text) => text.toLowerCase().startsWith(`${line}:`) && text.includes(wanted))).map((mail) => mail.uid);
}
