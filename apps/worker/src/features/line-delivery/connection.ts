import { encryptCredential } from '@line-crm/db';
import type { Env } from '../../worker-env.js';
import type { UberDirectKeys } from './uber-direct.js';

export interface LineDeliveryStore { id: string; name: string; lineAccountId: string }
interface ConnectionRow { credentials_encrypted: string | null; customer_id_tail: string | null; test_mode: number; broken: number; connected_at: string }

/** この環境で使えるか。使えない間は、連携の一覧にも左のメニューにも出さない。 */
export const lineDeliveryReady = (env: Env['Bindings']): boolean => env.LINE_DELIVERY_ENABLED === 'true' && Boolean(env.LINE_CREDENTIAL_ENCRYPTION_KEY?.trim());

export const NOT_READY = { ready: false, connected: false, broken: false, testMode: false, customerIdTail: null, connectedAt: null, openOrders: 0, otherServices: false };

export const connectionRow = (db: D1Database, accountId: string): Promise<ConnectionRow | null> =>
  db.prepare('SELECT credentials_encrypted,customer_id_tail,test_mode,broken,connected_at FROM line_delivery_connections WHERE account_id=?').bind(accountId).first<ConnectionRow>();

/** 鍵そのものは返さない。connectedAt は解除した後も残り、これまでの注文を見る入口になる。 */
export async function readConnection(db: D1Database, store: LineDeliveryStore) {
  const [row, used] = await Promise.all([connectionRow(db, store.lineAccountId), db.prepare(`SELECT
    (SELECT COUNT(*) FROM rt_delivery_orders WHERE store_id=?1 AND service='line' AND status IN('new','cooking','ready')) AS open,
    EXISTS(SELECT 1 FROM rt_delivery_orders WHERE store_id=?1 AND service<>'line' AND status IN('new','cooking','ready'))
      OR EXISTS(SELECT 1 FROM rt_delivery_service_states WHERE store_id=?1 AND connection_status<>'disconnected')
      OR EXISTS(SELECT 1 FROM rt_delivery_uber_connections WHERE store_id=?1 AND status<>'disconnected') AS others`).bind(store.id).first<{ open: number; others: number }>()]);
  if (!row) return { ...NOT_READY, ready: true };
  const connected = row.credentials_encrypted !== null;
  return { ready: true, connected, broken: connected && row.broken === 1, testMode: connected && row.test_mode === 1, customerIdTail: connected ? row.customer_id_tail : null, connectedAt: row.connected_at, openOrders: used?.open ?? 0, otherServices: used?.others === 1 };
}

export async function saveConnection(env: Env['Bindings'], db: D1Database, store: LineDeliveryStore, keys: UberDirectKeys, testMode: boolean, now: string): Promise<void> {
  const sealed = await encryptCredential(JSON.stringify(keys), env.LINE_CREDENTIAL_ENCRYPTION_KEY);
  await db.prepare(`INSERT INTO line_delivery_connections(account_id,store_id,credentials_encrypted,customer_id_tail,test_mode,broken,connected_at,updated_at) VALUES(?,?,?,?,?,0,?,?)
    ON CONFLICT(account_id) DO UPDATE SET store_id=excluded.store_id,credentials_encrypted=excluded.credentials_encrypted,customer_id_tail=excluded.customer_id_tail,test_mode=excluded.test_mode,broken=0,connected_at=excluded.connected_at,updated_at=excluded.updated_at`)
    .bind(store.lineAccountId, store.id, sealed, keys.customerId.slice(-4), testMode ? 1 : 0, now, now).run();
}

/** 終わっていない注文がある間は解除しない。解除したら鍵を消し、受け付けも同時に止める。 */
export async function removeConnection(db: D1Database, store: LineDeliveryStore, now: string): Promise<boolean> {
  const idle = "NOT EXISTS(SELECT 1 FROM rt_delivery_orders WHERE store_id=? AND service='line' AND status IN('new','cooking','ready'))";
  const [removed] = await db.batch([
    db.prepare(`UPDATE line_delivery_connections SET credentials_encrypted=NULL,customer_id_tail=NULL,test_mode=0,broken=0,updated_at=? WHERE account_id=? AND ${idle}`).bind(now, store.lineAccountId, store.id),
    db.prepare(`UPDATE line_delivery_settings SET accepting=0,version=version+1,updated_at=? WHERE account_id=? AND accepting=1 AND ${idle}`).bind(now, store.lineAccountId, store.id),
  ]);
  return removed!.meta.changes === 1;
}
