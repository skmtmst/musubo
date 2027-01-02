import { afterEach, beforeEach, expect, it } from 'vitest';
import { HQ_COMMON_INTERPOLATIONS, hqCommonInterpolationToken } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { mapHqInterpolationReferences } from '../features/interpolation/index.js';
import { CommonVarResolutionFailedError, expandSendCommonVars } from './interpolation-context.js';
import { mappedHqContent } from '../features/hq-broadcasts/preflight.js';

const tenant = '00000000-0000-4000-8000-000000000001';
const executionAt = '2027-01-01T03:00:00.000Z';
let fixture: SqliteD1;
beforeEach(() => {
  fixture = createTestD1();
  fixture.raw.exec(`
    INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('a','店A','a','unused','unused','${tenant}'),('b','店B','b','unused','unused','${tenant}');
    INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('friend-a','user-a','a','表示名A'),('friend-b','user-b','b','表示名B');
    INSERT INTO common_vars(id,line_account_id,name,var_key,value,status) VALUES
      ('phone-a','a','店の電話番号','store_phone','電話A','active'),('url-a','a','予約ページ','reservation_url','https://a.example.com','active'),
      ('phone-b','b','店の電話番号','store_phone','電話B','active'),('url-b','b','予約ページ','reservation_url','https://b.example.com','active');`);
  const insert = fixture.raw.prepare('INSERT OR REPLACE INTO friend_field_values(friend_id,field_id,value) VALUES(?,?,?)');
  for (const shop of ['a', 'b']) for (const [key, value] of Object.entries(FIELDS(shop))) insert.run(`friend-${shop}`, `fixed-${key}`, value);
});
afterEach(() => fixture.raw.close());

const FIELDS = (shop: string): Record<string, string> => ({
  name: `氏名${shop}`, kana: `かな${shop}`, birthday: shop === 'a' ? '2000-01-01' : '1990-01-01', age: '1',
  email: `${shop}@example.com`, tel: `番号${shop}`, address: `住所${shop}`, allergy: JSON.stringify([`品目${shop}`]),
});
const EXPECTED = (shop: 'a' | 'b'): Record<string, string> => ({
  '{{name}}': shop === 'a' ? '表示名A' : '表示名B',
  '{{account.name}}': shop === 'a' ? '店A' : '店B',
  '{{var.store_phone}}': shop === 'a' ? '電話A' : '電話B',
  '{{var.reservation_url}}': `https://${shop}.example.com`,
  '{{field.fixed_name}}': `氏名${shop}`, '{{field.fixed_kana}}': `かな${shop}`, '{{field.fixed_birthday}}': FIELDS(shop).birthday,
  '{{field.fixed_email}}': `${shop}@example.com`, '{{field.fixed_tel}}': `番号${shop}`, '{{field.fixed_address}}': `住所${shop}`, '{{field.fixed_allergy}}': `品目${shop}`,
  '{{date:md_w}}': '1月1日(金)', '{{date:ymd_w}}': '2027年1月1日(金)', '{{date:md}}': '1月1日', '{{date:ymd}}': '2027年1月1日',
  '{{date:slash_md_w}}': '1/1(金)', '{{date:slash_ymd_w}}': '2027/1/1(金)', '{{date:slash_md}}': '1/1', '{{date:slash_ymd}}': '2027/1/1',
});
const send = async (shop: 'a' | 'b', content: string) => {
  const mapped = await mapHqInterpolationReferences(fixture.db, tenant, shop, { messageContent: content }, undefined);
  return expandSendCommonVars(fixture.db, mapped.messageContent, { kind: 'broadcast', id: 'run' }, { lineAccountId: shop, friendId: `friend-${shop}`, messageType: 'text' }, executionAt);
};

it.each(HQ_COMMON_INTERPOLATIONS.map(item => [item.label, item.token]))('配った2店で、その店・その人の値に置き換わる：%s', async (_label, token) => {
  for (const shop of ['a', 'b'] as const) {
    const sent = await send(shop, token);
    if (token === '{{field.fixed_age}}') expect(sent).toMatch(/^\d{2}$/);
    else expect(sent).toBe(EXPECTED(shop)[token]);
  }
});

it('統括の一斉配信も、店名を先に入れた後に残りを同じ値へ置き換える', async () => {
  const content = HQ_COMMON_INTERPOLATIONS.map(item => item.token).join('\n');
  const mapped = mappedHqContent({ messageType: 'text', messageContent: content } as never, '店B', null);
  expect(await send('b', mapped.messageContent)).toBe(await send('b', content));
});

it('電話番号を登録していない店へは、記号のまま送らず止める', async () => {
  fixture.raw.exec("DELETE FROM common_vars WHERE id='phone-b'");
  await expect(send('b', '{{var.store_phone}}')).rejects.toBeInstanceOf(CommonVarResolutionFailedError);
});

it('店の定義を指す記法は、どの店でも使える物だけを読み替える', () => {
  expect(hqCommonInterpolationToken('{{field_ref:fixed-name:1:fixed_name}}')).toBe('{{field.fixed_name}}');
  expect(hqCommonInterpolationToken('{{var_ref:phone-a:3:store_phone}}')).toBe('{{var.store_phone}}');
  expect(hqCommonInterpolationToken('{{ name }}')).toBe('{{name}}');
  expect(hqCommonInterpolationToken('{{field_ref:pet:1:pet_name}}')).toBeNull();
  expect(hqCommonInterpolationToken('{{var_ref:hours:1:business_hours}}')).toBeNull();
  expect(hqCommonInterpolationToken('{{answer:form:block}}')).toBeNull();
});
