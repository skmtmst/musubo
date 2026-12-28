import { imageDimensions } from '../features/media/media-metadata/index.js';
import { builtinFileScan } from './file-scan.js';
import { validateChatUpload } from './chat-attachments.js';

/** Text files are download-only; other supported files reuse the existing signature/archive checks. */
export function validateAccountEmailAttachment(file: { filename?: string | null; mimeType: string; content: ArrayBuffer | Uint8Array | string }) {
  const filename = file.filename || 'attachment';
  if (filename.length > 240 || /[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/.test(filename)
    || !(file.content instanceof ArrayBuffer) || file.content.byteLength > 10 * 1024 * 1024) {
    throw new Error('invalid_attachment');
  }
  const bytes = new Uint8Array(file.content);
  if (/\.(txt|csv)$/i.test(filename) && ['text/plain', 'text/csv', 'application/octet-stream'].includes(file.mimeType)) {
    if (bytes.includes(0) || bytes[0] === 0x4d && bytes[1] === 0x5a || bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) throw new Error('invalid_text');
    return;
  }
  if (file.mimeType === 'image/gif' || file.mimeType === 'image/webp') {
    const side = imageDimensions(bytes, file.mimeType);
    if (builtinFileScan(bytes, { filename, mimeType: file.mimeType, sizeBytes: bytes.length, width: side?.width, height: side?.height }).verdict !== 'clean') throw new Error('invalid_image');
    return;
  }
  validateChatUpload(bytes, file.mimeType, filename);
  if (file.mimeType === 'application/pdf') {
    const window = 4 * 1024 * 1024;
    for (let offset = window - 32; offset < bytes.length; offset += window - 32) {
      const verdict = builtinFileScan(bytes, { filename, mimeType: file.mimeType, sizeBytes: bytes.length, tail: bytes.subarray(offset, offset + window) });
      if (verdict.verdict !== 'clean') throw new Error('unsafe_pdf');
    }
  }
}
