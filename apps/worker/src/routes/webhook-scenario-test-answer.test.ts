import { expect,it,vi } from 'vitest';
import type { LineClient,WebhookEvent } from '@line-crm/line-sdk';
import { handleEvent } from './webhook-definition-handle-event.js';

it('test answers only reply and never read/write live data or trigger automations',async()=>{
 const prepare=vi.fn(()=>{throw new Error('Test answer touched production data');});
 const replyMessage=vi.fn().mockResolvedValue(undefined);
 const event={type:'postback',postback:{data:'sq-test:44b2590c-05fd-4de1-b2e0-ade5b15a0fa8:0'},source:{type:'user',userId:'self'},timestamp:Date.now(),webhookEventId:'test-response',replyToken:'reply'} as WebhookEvent;
 await handleEvent({prepare} as unknown as D1Database,{replyMessage} as unknown as LineClient,event,'token','account','scope');
 expect(prepare).not.toHaveBeenCalled();
 expect(replyMessage).toHaveBeenCalledWith('reply',[{type:'text',text:expect.stringContaining('本番の回答には記録されません')}]);
});
