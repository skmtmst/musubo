import PostalMime, { type Email } from 'postal-mime';

const MAX_TEXT = 200_000;
const ENTITIES: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' };

/** 「&#44;」のような番号の文字を、元の文字に戻す。文字にならない番号は、そのまま残す。 */
export const plainNumbers = (text: string): string => text.replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (whole, hex?: string, decimal?: string) => {
  const code = hex ? parseInt(hex, 16) : Number(decimal);
  return (code < 32 && ![9, 10, 13].includes(code)) || (code >= 127 && code < 160) || (code >= 0xd800 && code < 0xe000) || code > 0x10ffff ? whole : String.fromCodePoint(code);
});

/**
 * HTML から文字だけを取り出す。閉じていない `<` がいくら並んでいても、前から1回読むだけで終わる
 * （外から届くメールなので、わざと重くした中身で処理を止めさせない）。
 */
export function htmlText(html: string): string {
  const out: string[] = [];
  let length = 0;
  const add = (part: string) => { out.push(part); length += part.length; };
  let at = 0;
  while (at < html.length && length < MAX_TEXT * 2) {
    const open = html.indexOf('<', at);
    if (open < 0) { add(html.slice(at)); break; }
    add(html.slice(at, open));
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const name = /^<\/?([a-z!?][a-z0-9-]*)/i.exec(html.slice(open, open + 20));
    if (!name) { add('<'); at = open + 1; continue; }
    const end = html.indexOf('>', open);
    if (end < 0) break;
    at = end + 1;
    const tag = name[1]!.toLowerCase();
    if (tag === 'br' || (tag === 'p' && html[open + 1] === '/')) add('\n');
    if ((tag === 'style' || tag === 'script') && html[open + 1] !== '/') {
      const close = tag === 'style' ? /<\/style/gi : /<\/script/gi;
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found) break;
      at = found.index;
    }
  }
  return plainNumbers(out.join('')).replace(/&(nbsp|lt|gt|quot|#39|amp);/gi, (_, key: string) => ENTITIES[key.toLowerCase()]!).replace(/\n{3,}/g, '\n\n').trim();
}

/** 文字だけを取り出す。HTML はそのまま画面に出さない。 */
export const mailText = (mail: Pick<Email, 'text' | 'html'>): string => plainNumbers(mail.text || htmlText(mail.html ?? '')).slice(0, MAX_TEXT);

type MimeNode = { childNodes: MimeNode[]; contentType: { parsed?: { value?: string } }; getTextContent(): string };
const processNodeTree = (PostalMime.prototype as unknown as { processNodeTree(): Promise<void> }).processNodeTree;

/** 部品が HTML を文字に直す所も、中身しだいで極端に重くなる。先に軽い文字だけにして渡す。 */
class StoreMailParser extends PostalMime {
  async processNodeTree(): Promise<void> {
    const lighten = (node: MimeNode): void => {
      if (node.contentType.parsed?.value === 'text/html') {
        const text = htmlText(node.getTextContent()).replace(/&/g, '&amp;').replace(/</g, '&lt;');
        node.getTextContent = () => text;
      }
      node.childNodes.forEach(lighten);
    };
    lighten((this as unknown as { root: MimeNode }).root);
    await processNodeTree.call(this);
  }
}

/** 中に入っている別のメールは開かず、添付として扱う。 */
export const parseStoreMail = (raw: ArrayBuffer): Promise<Email> =>
  new StoreMailParser({ attachmentEncoding: 'arraybuffer', maxNestingDepth: 20, maxHeadersSize: 256 * 1024, forceRfc822Attachments: true }).parse(raw);
