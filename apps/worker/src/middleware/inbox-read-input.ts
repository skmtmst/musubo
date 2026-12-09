import type { MiddlewareHandler } from 'hono';
import { inputError, validatedInputBody } from '../lib/input-errors.js';

/** 閲覧位置の主体・時刻・業務状態を呼出側に選ばせない。 */
export const requireOwnInboxReadInput: MiddlewareHandler = async (c, next) => {
  const body = validatedInputBody(c);
  if ((c.req.raw.body !== null && body === undefined) || Object.keys(body ?? {}).length || Object.keys(c.req.query()).length) {
    return inputError(c, { success: false, error: '既読の担当者や状態は指定できません' }, 400);
  }
  return next();
};
