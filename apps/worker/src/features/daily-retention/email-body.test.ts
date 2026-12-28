import { expect,test } from 'vitest';
import { emailBodyText, EMAIL_BODY_MAX_CHARACTERS } from './email-body.js';
import { unattributedEmailContent } from './unattributed.js';
import type { Env } from '../../worker-env.js';

const raw=(source:string,size?:number)=>({size:size??new TextEncoder().encode(source).length,
  arrayBuffer:async()=>new TextEncoder().encode(source).buffer,body:{cancel:async()=>{}}});
const environment=(object:unknown)=>({RAW_MAIL:{get:async()=>object}} as unknown as Env['Bindings']);

test('HTMLから店名・予約番号・日時を取り出し、画像・参照・実行用の要素を返さない',()=>{
 const body=emailBodyText(`<html><head><style>IGNORED_STYLE</style></head><body>
 <h1>銀座 &amp; 中央店</h1><table><tr><th>予約番号</th><td>BOOK-123</td></tr></table>
 <p>2030/06/01 18:00</p><a href="https://private.example.test/booking">予約の確認</a>
 <img src="https://private.example.test/image" alt="IGNORED_IMAGE">
 <script>IGNORED_SCRIPT</script><svg><text>IGNORED_SVG</text></svg>
 <iframe src="https://private.example.test/frame">IGNORED_FRAME</iframe>
 <p>https&#58;&#47;&#47;private.example.test/encoded</p></body></html>`,true);
 expect(body?.text).toContain('銀座 & 中央店');expect(body?.text).toContain('BOOK-123');expect(body?.text).toContain('2030/06/01 18:00');
 expect(body?.text).toContain('予約の確認');expect(body?.text).not.toMatch(/IGNORED|https|private\.example|[<>]/);
});
test('文字の本文でもリンク・画像の記法と制御文字を除く',()=>{
 const body=emailBodyText('銀座店\n予約: BOOK-123\n2030/06/01 18:00\n[確認](https://example.test/confirm) ![写真](https://example.test/a.png)\nhttps://example.test/x www.example.test mailto:private@example.test cid:photo data:image/png;base64,abc\n\u200b',false);
 expect(body?.text).toContain('BOOK-123');expect(body?.text).not.toMatch(/https|example|photo|image|base64|写真|\u200b/);
});
test('Unicode文字で上限を守り切詰めを知らせる',()=>{
 const body=emailBodyText('店'.repeat(EMAIL_BODY_MAX_CHARACTERS)+'😀',false)!;
 expect(Array.from(body.text)).toHaveLength(EMAIL_BODY_MAX_CHARACTERS);expect(body.truncated).toBe(true);
 const emoji=emailBodyText('😀'.repeat(EMAIL_BODY_MAX_CHARACTERS),false)!;
 expect(Array.from(emoji.text)).toHaveLength(EMAIL_BODY_MAX_CHARACTERS);expect(emoji.truncated).toBe(false);
});
test('MIME添付を返さず、HTMLだけのメールも文字で返す',async()=>{
 const source='From: sender@example.test\r\nSubject: store booking\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=part\r\n\r\n'+
 '--part\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>銀座店 BOOK-123 2030/06/01 18:00</p><img src="cid:attachment">\r\n'+
 '--part\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="PRIVATE_ATTACHMENT.txt"\r\n\r\nPRIVATE_ATTACHMENT_CONTENT\r\n--part--\r\n';
 const content=await unattributedEmailContent(environment(raw(source)),'key');
 expect(content.kind).toBe('available');
 if(content.kind!=='available')return;
 expect(content.bodyText).toContain('銀座店 BOOK-123');expect(JSON.stringify(content)).not.toMatch(/PRIVATE_ATTACHMENT|cid:|<img/);
});
test('画像だけの本文は、読めた件名・送り元と本文が読めない理由を返す',async()=>{
 const source='From: sender@example.test\r\nSubject: booking\r\nContent-Type: text/html\r\n\r\n<img src="https://example.test/photo">';
 const content=await unattributedEmailContent(environment(raw(source)),'key');
 expect(content).toMatchObject({kind:'available',subject:'booking',sender:'sender@example.test',bodyText:null,bodyUnavailableReason:'unreadable'});
});
test('原文なしと読取不能・上限超過を区別する',async()=>{
 expect(await unattributedEmailContent(environment(null),'key')).toEqual({kind:'gone'});
 expect(await unattributedEmailContent(environment(raw('',1024*1024+1)),'key')).toEqual({kind:'unreadable'});
 const failed={RAW_MAIL:{get:async()=>({size:5,arrayBuffer:async()=>{throw new Error('PRIVATE_BODY')}})}} as unknown as Env['Bindings'];
 expect(await unattributedEmailContent(failed,'key')).toEqual({kind:'unreadable'});
});
