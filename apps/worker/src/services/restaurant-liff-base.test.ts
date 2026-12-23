import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantLiffBase } from './restaurant-followup-delivery-variables.js';

let db: SqliteD1;
beforeEach(() => {
  db = createTestD1({ foreignKeys: true });
  db.raw.exec(`INSERT INTO tenants(id,name) VALUES ('tenant-a','A'), ('tenant-b','B');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret,liff_id)
      VALUES ('own','tenant-a','c1','Own','','','1234567890-own'), ('none','tenant-b','c2','None','','',NULL);`);
});
afterEach(() => db.raw.close());

it('空き案内は、共通のLIFFがあっても店のLIFFへ送る', async () => {
  expect(await restaurantLiffBase(db.db, 'own', 'https://liff.line.me/shared/')).toBe('https://liff.line.me/1234567890-own');
  expect(await restaurantLiffBase(db.db, 'own')).toBe('https://liff.line.me/1234567890-own');
});

it('店にLIFFが無いときだけ共通のLIFFを使い、どちらも無ければURLを作らない', async () => {
  expect(await restaurantLiffBase(db.db, 'none', 'https://liff.line.me/shared/')).toBe('https://liff.line.me/shared');
  expect(await restaurantLiffBase(db.db, 'none')).toBeNull();
});
