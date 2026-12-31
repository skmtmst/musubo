import { afterEach, beforeEach, expect, it } from 'vitest';
import { gapApp, gapCall, gapFixture, gapOwner } from '../test-utils/gap1.js';
import { accountSettings } from './account-settings.js';

const PATH = '/api/account-settings/hotel-stay-times';
let d: ReturnType<typeof gapFixture>;
beforeEach(() => { d = gapFixture(); d.raw.prepare("INSERT INTO account_styles(line_account_id,style,selection_mode,version,updated_at) VALUES('a','hotel','configured',1,'2026-10-01')").run(); });
afterEach(() => d.raw.close());
const app = (role = 'owner') => gapApp(d, [accountSettings], { ...gapOwner, role } as typeof gapOwner);
const read = (account = 'a') => gapCall(app(), `${PATH}?accountId=${account}`);
const save = (body: object, role = 'owner') => gapCall(app(role), PATH, 'PUT', { accountId: 'a', ...body });
const TIMES = { checkIn: '14:30', checkOut: '10:45' };
const saved = () => d.raw.prepare("SELECT value FROM account_settings WHERE line_account_id='a' AND key='hotel_stay_times'").get() as { value: string } | undefined;

it('保存する前は15:00と10:00を返し、読むだけでは書き込まない', async () => { expect((await (await read()).json() as { data: unknown }).data).toEqual({ checkIn: '15:00', checkOut: '10:00' }); expect(saved()).toBeUndefined(); });
it('2つの時刻だけを1か所に保存し、直すと置き換わる', async () => {
  expect((await save({ ...TIMES, extra: 1 })).status).toBe(200); expect(JSON.parse(saved()!.value)).toEqual(TIMES);
  expect((await save({ checkIn: '16:00', checkOut: '11:00' })).status).toBe(200); expect((await (await read()).json() as { data: unknown }).data).toEqual({ checkIn: '16:00', checkOut: '11:00' });
});
it.each([{ checkIn: '24:00', checkOut: '10:00' }, { checkIn: '15:07', checkOut: '10:00' }, { checkIn: '9:00', checkOut: '10:00' }, { checkIn: '15:00' }])('誤った時刻 %j は保存しない', async body => { expect((await save(body)).status).toBe(422); expect(saved()).toBeUndefined(); });
it('ホテル以外・ほかの店・担当者は変えられない', async () => {
  expect((await save(TIMES, 'staff')).status).toBe(403); expect((await save({ ...TIMES, accountId: 'b' })).status).toBe(404); expect((await read('b')).status).toBe(404);
  d.raw.exec("UPDATE account_styles SET style='salon'"); expect((await save(TIMES)).status).toBe(404); expect(saved()).toBeUndefined();
});
