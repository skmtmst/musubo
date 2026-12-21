import type { Broadcast } from '@line-crm/db';
import { legacyCorrectionContent } from './broadcast-correction-content.js';
import { GapError } from './gap-common.js';
import { parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set/index.js';
export const CORRECTION_TEXT = '先ほどのメッセージに誤りがありました。正しくは次のとおりです。〈ここに正しい内容〉';
/** Only a new draft and its immutable recipient set are written; never update the original. */
export async function createCorrection(db: D1Database, original: Broadcast, key: string, staffId: string) {
    if (original.status !== 'sent' || !original.line_account_id || original.hq_run_id)
        throw new GapError('correction_requires_sent_account_broadcast', 409);
    if(await db.prepare('SELECT 1 FROM broadcast_execution_contexts WHERE broadcast_id=?').bind(original.id).first())throw new GapError('correction_simulation_not_supported',409);
    const replay = await db.prepare('SELECT broadcast_id,original_id FROM broadcast_corrections WHERE account_id=? AND request_key=?').bind(original.line_account_id, key).first<{
        broadcast_id: string;
        original_id: string;
    }>();
    if (replay) {
        if (replay.original_id !== original.id)
            throw new GapError('idempotency_conflict', 409);
        return { broadcastId: replay.broadcast_id, replayed: true };
    }
    const parts = parseBroadcastMessageParts({ messageType: original.message_type, messageContent: original.message_content, messageBubblesJson: original.message_bubbles_json, messageOptionsJson: original.message_options_json, altText: original.alt_text });
    const textIndex = parts.findIndex(p => p.messageType === 'text');
    if (textIndex >= 0)
        parts[textIndex] = { ...parts[textIndex], messageContent: `${CORRECTION_TEXT}\n\n元のメッセージ：\n${parts[textIndex].messageContent}` };
    else
        parts.unshift({ id: crypto.randomUUID(), messageType: 'text', messageContent: CORRECTION_TEXT });
    if (parts.length > 5)
        throw new GapError('correction_message_limit', 409);
    const legacyContent = original.message_bubbles_json?null:legacyCorrectionContent(original.message_type,original.message_content);
    const bubbles = original.message_bubbles_json ? JSON.parse(original.message_bubbles_json) : [{ id: 'original', type: original.message_type, content: legacyContent }];
    const bubbleText = bubbles.findIndex((b: {
        type: string;
    }) => b.type === 'text');
    if (bubbleText >= 0)
        bubbles[bubbleText] = { ...bubbles[bubbleText], content: { ...bubbles[bubbleText].content, text: parts[textIndex].messageContent } };
    else
        bubbles.unshift({ id: crypto.randomUUID(), type: 'text', content: { text: CORRECTION_TEXT } });
    const sender = original.sender_id ? await db.prepare(`SELECT id FROM line_senders s WHERE id=? AND account_id=? AND status='active' AND (visibility='all' OR owner_staff_id=? OR EXISTS(SELECT 1 FROM staff_members WHERE id=? AND role IN ('owner','admin') AND is_active=1))`).bind(original.sender_id, original.line_account_id, staffId, staffId).first() : null;
    const options=original.message_options_json?JSON.parse(original.message_options_json):null;
    const contentOptions=options?JSON.stringify({buttons:options.buttons,resources:options.resources}):null;
    const id = crypto.randomUUID(), at = new Date().toISOString();
    // A single batch makes the idempotency record, draft, and recipients atomic.
    try {
        await db.batch([
            db.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,message_bubbles_json,target_type,status,line_account_id,correction_of_broadcast_id,sender_id,sender_snapshot_json,track_links,measure_opens,draft_step,created_at,segment_conditions,alt_text,message_options_json)
 VALUES(?,?,?,?,?,?,'draft',?,?,?,?,?,?,'message',?,?,?,?)`).bind(id, `訂正：${original.title}`, parts[0].messageType, parts[0].messageContent, JSON.stringify(bubbles), 'segment', original.line_account_id, original.id, sender ? original.sender_id : null, sender ? original.sender_snapshot_json : null, original.track_links, original.measure_opens ?? 1, at, JSON.stringify({ operator: 'AND', rules: [{ type: 'is_following', value: true }] }), original.alt_text??null,contentOptions),
            db.prepare('INSERT INTO broadcast_corrections(broadcast_id,original_id,account_id,request_key,created_by,created_at) VALUES(?,?,?,?,?,?)').bind(id, original.id, original.line_account_id, key, staffId, at),
            db.prepare(`INSERT INTO broadcast_correction_recipients(broadcast_id,friend_id)
 SELECT ?,friend_id FROM messages_log WHERE broadcast_id=? AND direction='outgoing' AND COALESCE(delivery_type,'')!='test' AND line_account_id=?
 UNION SELECT ?,friend_id FROM broadcast_send_claims WHERE broadcast_id=? AND state='sent' AND line_account_id=?
 UNION SELECT ?,id FROM friends WHERE ?='all' AND line_account_id=? AND is_following=1`).bind(id, original.id, original.line_account_id, id, original.id, original.line_account_id, id, original.target_type, original.line_account_id),
        ]);
    }
    catch (error) {
        const existing = await db.prepare('SELECT broadcast_id,original_id FROM broadcast_corrections WHERE account_id=? AND request_key=?').bind(original.line_account_id, key).first<{
            broadcast_id: string;
            original_id: string;
        }>();
        if (!existing)
            throw error;
        if (existing.original_id !== original.id)
            throw new GapError('idempotency_conflict', 409);
        return { broadcastId: existing.broadcast_id, replayed: true };
    }
    return { broadcastId: id, replayed: false };
}
export { prepareCorrectionRecipients } from './broadcast-correction-delivery.js';
