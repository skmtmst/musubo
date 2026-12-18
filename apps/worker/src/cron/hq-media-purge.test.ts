import {expect,it,vi} from 'vitest';
import type {Env} from '../worker-env.js';
import {scheduled} from './scheduled.js';
import {scheduledLane} from '../services/scheduled-job-isolation.js';

it('削除のtickはsix-hourlyと別の起動として登録する',()=>{
  expect(scheduledLane('3-58/5 * * * *')).toBe('hqMediaPurge');
});

it('専用tickは既定OFFで、D1にも既存の定期処理にも触らない',async()=>{
  const prepare=vi.fn(()=>{throw new Error('must not query');});
  await scheduled({cron:'3-58/5 * * * *',scheduledTime:Date.now()} as ScheduledEvent,{DB:{prepare}} as unknown as Env['Bindings'],{} as ExecutionContext);
  expect(prepare).not.toHaveBeenCalled();
});
