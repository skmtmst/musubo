import type { Message } from '@line-crm/line-sdk';
import { createNotificationOnce, getFirstMessageSource, jstNow, type EntryRoute, type TemplateRow } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import { buildMessages, parseBroadcastMessageParts, type BroadcastMessagePart } from '../features/broadcasts/broadcast-message-set/index.js';
import { parseQuestion } from '../features/scenarios/scenario-question/index.js';
import { effectiveBroadcastSender } from './broadcast-sender.js';
import { appendFriendToTrackedLinks } from './auto-track.js';
import { expandSendCommonVars } from './interpolation-context.js';
import { messageToLogPayload } from './message-log-payload.js';
import { buildMessage } from './line-message.js';
import { decorateTapExtras } from './tap-extras.js';

/** 質問は、答えを受け取る先がシナリオの通にしか無いので、最初のメッセージでは扱わない。 */
const isQuestion = (row: TemplateRow): boolean => parseQuestion(row.question_json) !== null;

const partsOf = (row: TemplateRow): BroadcastMessagePart[] => parseBroadcastMessageParts({
  messageType: row.message_type, messageContent: row.message_content, messageBubblesJson: row.message_bubbles_json,
});

/** 新しく選んだ物が、このアカウントの友だちへ送れる物かを確かめる。送れなければ直し方を返す。 */
export async function firstMessageSelectionError(
  db: D1Database, id: string, lineAccountId: string | null, canUseShared: boolean,
): Promise<string | null> {
  const source = await getFirstMessageSource(db, id, lineAccountId);
  const missing = 'このアカウントのテンプレートから選び直してください';
  if (source.kind === 'shared') return canUseShared ? null : missing;
  if (source.kind === 'unavailable') return source.reason === 'unpublished' ? 'このテンプレートはまだ公開されていません。公開してから選んでください' : missing;
  if (isQuestion(source.row)) return '質問のテンプレートは最初のメッセージに使えません。シナリオに入れて「始めるシナリオ」で選んでください';
  try {
    partsOf(source.row);
    return null;
  } catch {
    return 'このテンプレートの中身に送れない部分があります。テンプレートを直してから選んでください';
  }
}

export interface FirstMessage {
  messages: Message[];
  templateId: string | null;
  sender: { id: string; snapshotJson: string } | null;
}

interface Recipient { lineAccountId: string | null; friendId: string; workerUrl?: string }

/** 送る直前の中身を組み立てる。送れない物は別の文に替えず、例外で止める。 */
export async function buildFirstMessage(
  db: D1Database, route: Pick<EntryRoute, 'id'> & { intro_template_id: string }, to: Recipient,
): Promise<FirstMessage> {
  const expand = (content: string, messageType: string) => expandSendCommonVars(
    db, content, { kind: 'notification', id: route.id }, { lineAccountId: to.lineAccountId, friendId: to.friendId, messageType });
  const source = await getFirstMessageSource(db, route.intro_template_id, to.lineAccountId);
  if (source.kind === 'unavailable') throw new Error(`entry_first_message_${source.reason}`);
  if (source.kind === 'shared') {
    const { message_type: type, message_content: content } = source.row;
    return { messages: [buildMessage(type, await expand(content, type))], templateId: null, sender: null };
  }
  const { row } = source;
  if (isQuestion(row)) throw new Error('entry_first_message_question');
  const parts: BroadcastMessagePart[] = [];
  for (const part of partsOf(row)) {
    parts.push({
      ...part,
      messageContent: await expand(part.messageContent, part.messageType),
      altText: part.altText ? await expand(part.altText, 'text') : part.altText,
    });
  }
  let messages = buildMessages(parts);
  if (JSON.stringify(messages).includes('"tapExtras"')) {
    const workerUrl = to.workerUrl ?? '';
    const decorated = await decorateTapExtras(db, messages, workerUrl, to.lineAccountId, row.id);
    messages = JSON.parse(await appendFriendToTrackedLinks(db, JSON.stringify(decorated), workerUrl, to.friendId)) as Message[];
  }
  const stored = { sender_id: row.sender_id ?? null, sender_snapshot_json: row.sender_snapshot_json ?? null, line_account_id: row.line_account_id };
  const sender = await effectiveBroadcastSender(db, stored);
  return {
    messages: sender ? messages.map((message) => ({ ...message, sender })) : messages,
    templateId: row.id,
    sender: sender ? { id: stored.sender_id!, snapshotJson: stored.sender_snapshot_json! } : null,
  };
}

/** 届けた中身を、受信箱と送信数が読む履歴へ残す。 */
export async function logFirstMessage(db: D1Database, sent: FirstMessage, to: Recipient): Promise<void> {
  try {
    await db.batch(sent.messages.map((message) => {
      const { messageType, content } = messageToLogPayload(message);
      return db.prepare(
        `INSERT INTO messages_log (id, friend_id, direction, message_type, content, delivery_type, source, line_account_id, template_id_at_send, sender_id, sender_snapshot_json, created_at)
         VALUES (?, ?, 'outgoing', ?, ?, 'push', 'friend_add', ?, ?, ?, ?, ?)`,
      ).bind(crypto.randomUUID(), to.friendId, messageType, content, to.lineAccountId, sent.templateId, sent.sender?.id ?? null, sent.sender?.snapshotJson ?? null, jstNow());
    }));
  } catch {
    // 届いた事実は台帳に残っている。履歴の失敗で、後ろの案内を止めない。
    logger.error('entry_first_message.history_failed');
  }
}

/** 中身を用意できずに送らなかったことを、店のお知らせに1日1件だけ残す。 */
export async function notifyFirstMessageUnavailable(db: D1Database, routeId: string, lineAccountId: string | null): Promise<void> {
  if (!lineAccountId) return;
  try {
    await createNotificationOnce(db, {
      eventType: 'entry_first_message_unavailable',
      title: '友だち追加URLの最初のメッセージを送れませんでした',
      body: '選んでいるテンプレートが使えないため、最初のメッセージを送らずに止めました。友だち追加URLの「最初のメッセージ」と、テンプレートの中身を確認してください。',
      channel: 'dashboard', category: 'error', lineAccountId,
      metadata: { entryRouteId: routeId, day: jstNow().slice(0, 10) },
      sameKeys: ['entryRouteId', 'day'],
    });
  } catch {
    logger.error('entry_first_message.notification_failed');
  }
}
