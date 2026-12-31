import { Hono } from 'hono';
import { expect, it } from 'vitest';
import { htmlSecurityMiddleware } from './html-security.js';

it('Shopify の管理画面に出す画面だけ、作った側の出せる場所の決まりを残す', async () => {
  const app = new Hono();
  app.use('*', htmlSecurityMiddleware as never);
  app.get('/shopify', (c) => { c.header('Content-Security-Policy', 'frame-ancestors https://a.myshopify.com https://admin.shopify.com'); return c.html('<p>'); });
  app.get('/other', (c) => { c.header('Content-Security-Policy', 'frame-ancestors *'); return c.html('<p>'); });
  const shopify = await app.request('/shopify');
  expect(shopify.headers.get('Content-Security-Policy')).toBe('frame-ancestors https://a.myshopify.com https://admin.shopify.com');
  expect(shopify.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect((await app.request('/other')).headers.get('Content-Security-Policy')).toContain('https://*.line.me');
});
