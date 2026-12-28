import { expect, it } from 'vitest';
import { bodyParts } from './body-parts.js';

it('入れ子の部分に、読む時の番号を付ける。転送された別のメールは1つとして扱う', () => {
  const text = '("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 10 1)';
  const photo = '("IMAGE" "JPEG" ("NAME" "a (1) \\"x\\".jpg") "<i>" NIL "BASE64" 400 NIL ("ATTACHMENT" ("FILENAME" "a.jpg")) NIL)';
  const inner = '("MESSAGE" "RFC822" NIL NIL NIL "7BIT" 900 ("d" "s") ("TEXT" "PLAIN" NIL NIL NIL "7BIT" 3 1) 12)';
  expect(bodyParts(`((${text}${photo} "RELATED" ("BOUNDARY" "b"))${inner} "MIXED")`).map((row) => [row.section, row.type, row.octets])).toEqual([['1.1', 'text/plain', 10], ['1.2', 'image/jpeg', 400], ['2', 'message/rfc822', 900]]);
  expect(bodyParts(photo)).toEqual([{ section: '1', type: 'image/jpeg', octets: 400, single: true }]);
});
it('壊れた表や、深すぎる表では何も返さない', () => {
  for (const source of ['', '((', '("TEXT"', '('.repeat(100_000), '(NIL)']) expect(bodyParts(source)).toEqual([]);
});
