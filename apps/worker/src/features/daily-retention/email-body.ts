import { Parser } from 'htmlparser2';

export const EMAIL_BODY_MAX_CHARACTERS = 10_000;
const hiddenElements = new Set(['head','script','style','noscript','template','iframe','frame','frameset',
  'object','embed','svg','math','canvas','audio','video','picture','form']);
const blocks = new Set(['p','div','section','article','header','footer','aside','h1','h2','h3','h4','h5','h6',
  'li','ul','ol','dl','dt','dd','blockquote','br','hr','table','tr','td','th','pre']);

/** DOMを作らず文字だけを集める。属性・画像・外部参照は使わず、HTMLを実行しない。 */
function htmlText(source:string):string {
  const parts:string[]=[];
  const hidden:boolean[]=[];
  const parser=new Parser({
    onopentag(name) {
      if(hidden.length>=256)throw new Error('email_html_depth');
      const suppressed=hidden.at(-1)===true||hiddenElements.has(name);
      hidden.push(suppressed);
      if(!suppressed&&blocks.has(name))parts.push('\n');
    },
    ontext(text) { if(hidden.at(-1)!==true)parts.push(text); },
    onclosetag(name) {
      const suppressed=hidden.pop();
      if(!suppressed&&blocks.has(name))parts.push('\n');
    },
  },{decodeEntities:true,lowerCaseTags:true});
  parser.end(source);
  return parts.join('');
}

export function emailBodyText(source:string,isHtml:boolean):{text:string;truncated:boolean}|null {
  let text:string;
  try { text=isHtml?htmlText(source):source; }
  catch { return null; }
  text=text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu,'')
    .replace(/!\[[^\]\r\n]*\]\([^\r\n)]*\)/gu,'')
    .replace(/\[([^\]\r\n]+)\]\([^\r\n)]*\)/gu,'$1')
    .replace(/\b[a-z][a-z0-9+.-]{1,24}:\/\/[^\s<>"']+/giu,'')
    .replace(/\b(?:mailto|tel|sms|cid|data|javascript|file):[^\s<>"']+/giu,'')
    .replace(/\b(?:[a-z0-9._%+-]+@)?(?:[a-z0-9-]+\.)+[a-z]{2,63}(?:[/?#][^\s<>"']*)?/giu,'')
    .replace(/[<>]/gu,'')
    .replace(/\r\n?/gu,'\n')
    .replace(/[ \t]+/gu,' ')
    .replace(/ *\n */gu,'\n')
    .replace(/\n{3,}/gu,'\n\n')
    .trim();
  if(!text)return null;
  // 文字の途中でサロゲートを切らず、取り出す配列も上限付近に限定する。
  const clipped=Array.from(text.slice(0,EMAIL_BODY_MAX_CHARACTERS*2+2)).slice(0,EMAIL_BODY_MAX_CHARACTERS).join('');
  return {text:clipped,truncated:clipped.length<text.length};
}
