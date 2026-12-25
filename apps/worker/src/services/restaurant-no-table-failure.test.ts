import { expect, it } from 'vitest';
import { noTableFailure } from './restaurant-no-table-failure.js';

it.each([
  ['卓を選んでいない', null, [], 'availability_conflict', '人数が入る空き卓がありません'],
  ['選んだ卓が埋まっている', 't1', [{ id: 't2' }], 'table_conflict', 'その卓には'],
  ['選んだ卓は空いているが、卓が決まっていない予約の席が足りない', 't1', [{ id: 't1' }], 'availability_conflict', '卓が決まっていない予約'],
  ['つなげた卓の片方を選んだ', 't2', [{ id: 't1', tableIds: ['t1', 't2'] }], 'availability_conflict', '卓が決まっていない予約'],
])('%s時の理由', (_name, tableId, available, code, message) => {
  const failure = noTableFailure(tableId, available);
  expect(failure.code).toBe(code);
  expect(failure.error).toContain(message);
});
