import { expect, it } from 'vitest';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
import { resolvePortableMenuActions } from './rich-menu-portable-actions.js';

it.each([
  ['https://admin.musubo.jp/booking', false],
  ['https://stg-admin.musubo.jp/coupons', false],
  ['https://codex-development.nen-line-stg-admin-git.pages.dev/booking', false],
  ['/visit-stamps', false],
  ['https://shop.example.test/reserve', true],
] as const)('店舗変数から解決したURLにも公開前検査を適用する: %s', async (uri, allowed) => {
  const sql = createTestD1({ foreignKeys: true });
  try {
    sql.raw.exec(`INSERT INTO tenants(id,name) VALUES('t','本部');
      INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('a','t','channel','店舗','fixture','fixture');`);
    sql.raw.prepare("INSERT INTO common_vars(id,name,var_key,type,value,line_account_id) VALUES('v','予約先','booking','url',?,'a')").run(uri);
    const result = resolvePortableMenuActions(sql.db, {tenantId:'t',actorId:'owner',role:'owner',readOnly:false,accountScoped:false}, 'a', [{
      id:'area',label:'予約',bounds:{x:0,y:0,width:2500,height:1686},actionType:'uri',intent:'url',
      actionData:{uri:'https://shop.example.test/'},dataBindings:{uri:'予約先'},
    }]);
    if (allowed) expect((await result).data.area.uri).toBe(uri);
    else await expect(result).rejects.toThrow('INVALID_ACTION');
    expect(sql.raw.prepare('SELECT COUNT(*) n FROM rich_menu_groups').get()).toEqual({n:0});
  } finally { sql.raw.close(); }
});
