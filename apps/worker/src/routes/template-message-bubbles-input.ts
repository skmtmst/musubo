import { parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set/index.js';
import { validateTemplateMessage } from '../services/template-message-validation.js';

/** 保存する全通を検査する。参照型はコピー元に依存するため、この受け口では扱わない。 */
export function readTemplateMessageBubbles(value: unknown) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw new Error('本文は1〜5通で指定してください');
  for (const bubble of value) {
    if (!bubble || typeof bubble !== 'object' || !['text', 'image', 'flex', 'carousel', 'imagemap'].includes(bubble.type)
      || !bubble.content || typeof bubble.content !== 'object' || ['templateId', 'hqTemplateId', 'assetId'].some(key => bubble.content[key])) {
      throw new Error('各通の本文を確認してください');
    }
  }
  const parts = parseBroadcastMessageParts({ messageType: 'text', messageContent: '', messageBubbles: value });
  for (const part of parts) {
    const checked = validateTemplateMessage(part.messageType, part.messageContent);
    if (!checked.ok) throw new Error(checked.error);
    if (part.altText && part.altText.length > 400) throw new Error('画像の代わりの文は400文字以内にしてください');
  }
  return { parts, json: JSON.stringify(value) };
}
