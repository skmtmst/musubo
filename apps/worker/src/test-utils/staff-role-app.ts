import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { staff } from '../routes/staff.js';

/** 本人APIと画面の接続を、実際のHTTP応答で試す。 */
export function staffRoleApp(current: Env['Variables']['staff']) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', current); await next(); });
  app.route('/', staff);
  return app;
}
