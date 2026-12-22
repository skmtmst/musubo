import type { Context } from 'hono';
import type { Broadcast } from '@line-crm/db';
import type { Message } from '@line-crm/line-sdk';
import type { Env } from '../worker-env.js';
import { resolveLineSender, type SenderSnapshot } from './line-senders.js';
import { GapError, gapWrite } from './gap-common.js';
export async function selectedBroadcastSender(c: Context<Env>, account: string | null | undefined, id: unknown) {
    if (id == null || id === '')
        return { senderId: null, senderSnapshotJson: null };
    gapWrite(c);
    if (typeof id !== 'string' || !account)
        throw new GapError('invalid_sender');
    const sender = await resolveLineSender(c.env.DB, account, c.get('staff'), id);
    return { senderId: sender ? id : null, senderSnapshotJson: sender ? JSON.stringify(sender) : null };
}
/** Deactivation preserves reservations; retirement alone replaces the personal identity. */
export async function effectiveBroadcastSender(db: D1Database, b: Pick<Broadcast, 'sender_id' | 'sender_snapshot_json' | 'line_account_id'>): Promise<SenderSnapshot | null> {
    if (!b.sender_id || !b.sender_snapshot_json)
        return null;
    const row = await db.prepare(`SELECT s.visibility,s.owner_staff_id,sm.is_active FROM line_senders s LEFT JOIN staff_members sm ON sm.id=s.owner_staff_id WHERE s.id=? AND s.account_id=?`).bind(b.sender_id, b.line_account_id).first<{
        visibility: string;
        owner_staff_id: string | null;
        is_active: number | null;
    }>();
    if (!row || (row.visibility === 'owner_only' && row.is_active !== 1))
        return null;
    const snapshot = JSON.parse(b.sender_snapshot_json) as SenderSnapshot;
    if (!snapshot || typeof snapshot.name !== 'string')
        throw new Error('invalid_sender_snapshot');
    return snapshot;
}
export function withBroadcastSender(messages: Message[], sender: SenderSnapshot | null): Message[] {
    return sender ? messages.map(message => ({ ...message, sender })) : messages;
}
export async function mayUseBroadcastSender(c: Context<Env>, b: Pick<Broadcast,'sender_id'|'line_account_id'>): Promise<boolean> {
    if (!b.sender_id)
        return true;
    const row = await c.env.DB.prepare('SELECT visibility,owner_staff_id FROM line_senders WHERE id=? AND account_id=?').bind(b.sender_id, b.line_account_id).first<{
        visibility: string;
        owner_staff_id: string | null;
    }>();
    const staff = c.get('staff');
    return !!row && (row.visibility === 'all' || row.owner_staff_id === staff.id || ['owner', 'admin'].includes(staff.role));
}

/** Retirement changes the delivered identity; keep the sent record consistent with LINE. */
export async function sendingBroadcastSender(db:D1Database,b:Broadcast):Promise<SenderSnapshot|null>{
 const sender=await effectiveBroadcastSender(db,b);
 if(b.sender_id&&!sender)await db.prepare("UPDATE broadcasts SET sender_id=NULL,sender_snapshot_json=NULL WHERE id=? AND status='sending'").bind(b.id).run();
 return sender;
}
