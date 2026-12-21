import { Hono } from 'hono';
import { getBroadcastById } from '@line-crm/db';
import { BROADCAST_DEFINITION_EDIT_KEY } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { gapWrite, gapKey, GapError } from '../services/gap-common.js';
import { createCorrection } from '../services/broadcast-corrections.js';
import { canAccessBroadcast, broadcastWriteBoundary } from './broadcasts-definition.js';
export const broadcastCorrections = new Hono<Env>();
broadcastCorrections.onError((e, c) => c.json({ success: false, error: e instanceof GapError ? e.code : 'correction_unavailable' }, e instanceof GapError ? e.status : 503));
broadcastCorrections.post('/api/broadcasts/:id/correction', async (c) => {
    gapWrite(c);
    const b = await getBroadcastById(c.env.DB, c.req.param('id'));
    if (!b || !await canAccessBroadcast(c.env.DB, c.get('staff'), b))
        throw new GapError('not_found', 404);
    const boundary = await broadcastWriteBoundary(c, [b.line_account_id], { operationKey: BROADCAST_DEFINITION_EDIT_KEY });
    if (!boundary.allowed)
        throw new GapError('forbidden', 403);
    const result = await createCorrection(c.env.DB, b, gapKey(c), c.get('staff').id);
    return c.json({ success: true, data: { broadcastId: result.broadcastId } }, result.replayed ? 200 : 201);
});
