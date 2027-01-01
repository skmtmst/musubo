import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono } from 'hono';
import {
  listMessageTemplates,
  getMessageTemplateById,
  createMessageTemplate,
  updateMessageTemplate,
  deleteMessageTemplate,
} from '@line-crm/db';
import type { MessageTemplate } from '@line-crm/db';
import { listResponse } from '../lib/list-etag.js';
import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';

const messageTemplates = new Hono<Env>();

function serialize(t: MessageTemplate) {
  return {
    id: t.id,
    name: t.name,
    messageType: t.message_type,
    messageContent: t.message_content,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

// GET /api/message-templates — list all
messageTemplates.get('/api/message-templates', async (c) => {
  try {
    const templates = await listMessageTemplates(c.env.DB);
    // 同じ中身なら304（list-etag）。
    return listResponse(c, { success: true, data: templates.map(serialize) });
  } catch (err) {
    throw err;
  }
});

// GET /api/message-templates/:id — get by id
messageTemplates.get('/api/message-templates/:id', async (c) => {
  try {
    const t = await getMessageTemplateById(c.env.DB, c.req.param('id'));
    if (!t) return c.json({ success: false, error: 'Not found' }, 404);
    return c.json({ success: true, data: serialize(t) });
  } catch (err) {
    throw err;
  }
});

// POST /api/message-templates — create
messageTemplates.post('/api/message-templates', requireRole('owner', 'admin'), inputJsonBoundary({"name":["string"],"messageType":["string"],"messageContent":["string"]}), async (c) => {
  try {
    const body = await c.req.json<{
      name: string;
      messageType: 'text' | 'flex';
      messageContent: string;
    }>();

    if (!body.name || !body.messageType || !body.messageContent) {
      return inputError(c, { success: false, error: 'name, messageType, messageContent are required' }, 400, ["name","messageType","messageContent"]);
    }

    if (!['text', 'flex'].includes(body.messageType)) {
      return inputError(c, { success: false, error: 'messageType must be text or flex' }, 400, ["messageType"]);
    }


    if (body.messageType === 'flex') {
      try {
        JSON.parse(body.messageContent);
      } catch {
        return inputError(c, { success: false, error: 'messageContent must be valid JSON for flex type' }, 422, ["messageContent"]);
      }
    }

    const t = await createMessageTemplate(c.env.DB, {
      name: body.name,
      messageType: body.messageType,
      messageContent: body.messageContent,
    });
    return c.json({ success: true, data: serialize(t) }, 201);
  } catch (err) {
    throw err;
  }
});

// PUT /api/message-templates/:id — update
messageTemplates.put('/api/message-templates/:id', requireRole('owner', 'admin'), inputJsonBoundary({"name":["string"],"messageType":["string"],"messageContent":["string"]}), async (c) => {
  try {
    const body = await c.req.json<{
      name?: string;
      messageType?: 'text' | 'flex';
      messageContent?: string;
    }>();

    if (body.messageType && !['text', 'flex'].includes(body.messageType)) {
      return inputError(c, { success: false, error: 'messageType must be text or flex' }, 400, ["messageType"]);
    }


    if (body.messageContent !== undefined && !body.messageContent) {
      return inputError(c, { success: false, error: '本文を入力してください' }, 400, ["messageContent"]);
    }

    const existing = await getMessageTemplateById(c.env.DB, c.req.param('id'));
    if (!existing) return c.json({ success: false, error: 'Not found' }, 404);
    const effectiveType = body.messageType ?? existing.message_type;
    const effectiveContent = body.messageContent ?? existing.message_content;

    if (effectiveType === 'flex') {
      try {
        JSON.parse(effectiveContent);
      } catch {
        return inputError(c, { success: false, error: 'messageContent must be valid JSON for flex type' }, 422, ["messageContent"]);
      }
    }

    const t = await updateMessageTemplate(c.env.DB, c.req.param('id'), {
      name: body.name,
      messageType: body.messageType,
      messageContent: body.messageContent,
    });
    if (!t) return c.json({ success: false, error: 'Not found' }, 404);
    return c.json({ success: true, data: serialize(t) });
  } catch (err) {
    throw err;
  }
});


messageTemplates.delete('/api/message-templates/:id', requireRole('owner', 'admin'), async (c) => {
  try {
    const deleted = await deleteMessageTemplate(c.env.DB, c.req.param('id'));
    if (!deleted) return c.json({ success: false, error: 'Not found' }, 404);
    return c.json({ success: true });
  } catch (err) {
    throw err;
  }
});

export { messageTemplates };
