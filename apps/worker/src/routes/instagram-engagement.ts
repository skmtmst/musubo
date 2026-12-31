import { blockEcMileageWrite } from '../services/mileage-write-guard.js';
import { requireRole } from '../middleware/role-guard.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { verifyInstagramSignature } from '../services/instagram.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono } from 'hono';
import { applyMileageRulesForEvent, getFriendById, isDeletedCustomerId } from '@line-crm/db';
import type { Env } from '../worker-env.js';

const ALLOWED_EVENTS = new Set([
  'instagram_dm_received',
  'instagram_comment_created',
  'instagram_story_mentioned',
]);

const instagramEngagement = new Hono<Env>();

instagramEngagement.post('/api/integrations/ig-harness/engagement', requireRole('owner','admin'), inputJsonBoundary(), async (c) => {
  // 外部のIG連携用。通常のログイン認証に加えて本文と時刻の署名を必須にする。
  const secret=c.env.IG_HARNESS_LINK_SECRET;
  if (!secret) return c.json({success:false,error:'unconfigured'},503);
  const timestamp=c.req.header('X-IG-Harness-Timestamp');
  const raw=await c.req.text();
  if (!timestamp || !/^\d{10}$/.test(timestamp)
    || Math.abs(Date.now()/1000-Number(timestamp))>300
    || !await verifyInstagramSignature(timestamp+'.'+raw,c.req.header('X-IG-Harness-Signature'),secret)) {
    return c.json({success:false,error:'invalid_signature'},401);
  }
  let body: {
    friendId?: unknown;
    eventType?: unknown;
    sourceEventId?: unknown;
    subjectKey?: unknown;
    metadata?: unknown;
  };
  try {
    body = JSON.parse(raw);
  } catch {
    return inputError(c, { success: false, error: 'invalid_json' }, 400, []);
  }

  const friendId = typeof body.friendId === 'string' ? body.friendId.trim() : '';
  const eventType = typeof body.eventType === 'string' ? body.eventType : '';
  const sourceEventId = typeof body.sourceEventId === 'string' ? body.sourceEventId.trim() : '';
  const subjectKey = typeof body.subjectKey === 'string' ? body.subjectKey.slice(0, 256) : null;
  const metadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
    ? body.metadata as Record<string, unknown>
    : {};

  if (!friendId || friendId.length > 128 || !sourceEventId || sourceEventId.length > 256) {
    return inputError(c, { success: false, error: 'invalid_identity' }, 422, ["friendId","sourceEventId"]);
  }
  if (!ALLOWED_EVENTS.has(eventType)) {
    return inputError(c, { success: false, error: 'invalid_event_type' }, 422, ["eventType"]);
  }
  if (JSON.stringify(metadata).length > 4096) {
    return c.json({ success: false, error: 'metadata_too_large' }, 413);
  }

  if (isDeletedCustomerId(friendId)) return c.json({success:false,error:'friend_not_found'},404);
  const friend=await getFriendById(c.env.DB,friendId);
  if (!friend?.line_account_id || !await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[friend.line_account_id??null])) {
    return c.json({success:false,error:'friend_not_found'},404);
  }

  const blocked=await blockEcMileageWrite(c,friend.line_account_id);
  if(blocked)return blocked;

  try {
    const result = await applyMileageRulesForEvent(c.env.DB, {
      eventType,
      source: 'instagram',
      sourceEventId,
      friendId,
      subjectKey,
      metadata,
    });
    return c.json({ success: true, data: { eventId: result.event.id, queued: true } }, 202);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Mileage friend not found:')) {
      return c.json({ success: false, error: 'friend_not_found' }, 404);
    }
    throw error;
  }
});

export { instagramEngagement };
