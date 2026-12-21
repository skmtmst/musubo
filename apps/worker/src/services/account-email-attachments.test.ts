import { expect, it } from 'vitest';
import { validateAccountEmailAttachment } from './account-email-attachments.js';

it('拡張子がテキストでも実行形式と危険な名前を拒む', () => {
  for (const bytes of [[0x4d, 0x5a], [0x7f, 0x45, 0x4c, 0x46]]) {
    expect(() => validateAccountEmailAttachment({ filename: 'safe.txt', mimeType: 'text/plain', content: new Uint8Array(bytes).buffer })).toThrow();
  }
  expect(() => validateAccountEmailAttachment({ filename: 'safe\r\n.txt', mimeType: 'text/plain', content: new Uint8Array([65]).buffer })).toThrow();
});

it('PDFの先頭4MiB以降にも危険な指示がないか調べる', () => {
  const content = new Uint8Array(9 * 1024 * 1024).fill(32);
  content.set(new TextEncoder().encode('%PDF-1.7\n'));
  const file = { filename: 'safe.pdf', mimeType: 'application/pdf', content: content.buffer };
  expect(() => validateAccountEmailAttachment(file)).not.toThrow();
  content.set(new TextEncoder().encode('/JavaScript'), 8 * 1024 * 1024 + 100);
  expect(() => validateAccountEmailAttachment(file)).toThrow();
});
