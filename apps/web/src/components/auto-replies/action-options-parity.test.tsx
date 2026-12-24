// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
const mocks=vi.hoisted(()=>({templates:vi.fn(),reminders:vi.fn(),events:vi.fn(),marks:vi.fn()}))
vi.mock('@/contexts/account-context',()=>({useAccount:()=>({selectedAccountId:'a'})}))
vi.mock('@/lib/api',()=>({api:{
  tags:{list:async()=>({success:true,data:[]})},friendFields:{list:async()=>({success:true,data:[]})},supportMarks:{list:mocks.marks},scenarios:{list:async()=>({success:true,data:[]})},commonVars:{list:async()=>({success:true,data:[]})},notifications:{operatorRules:{list:async()=>({success:true,data:{items:[]}})}},templates:{list:mocks.templates},reminders:{list:mocks.reminders}},eventsApi:{listEvents:mocks.events}}))
import {useActionOptions} from './inline-action-list'
afterEach(cleanup)
test('処理で選ぶテンプレート・リマインダ・イベントを選択中の店から読む',async()=>{
  mocks.templates.mockResolvedValue({success:true,data:[{id:'t',name:'案内',folderId:'folder-1',messageType:'text',messageContent:'本文の見本'}]})
  mocks.reminders.mockResolvedValue({success:true,data:[{id:'r',name:'翌日'}]})
  mocks.events.mockResolvedValue({items:[{id:'e',name:'相談会'}]})
  mocks.marks.mockResolvedValue({success:true,data:[{id:'m',name:'要折り返し',archivedAt:'2026-11-01T00:00:00Z'}]})
  const {result}=renderHook(useActionOptions)
  await waitFor(()=>expect(result.current).toMatchObject({templates:[{id:'t',name:'案内'}],reminders:[{id:'r',name:'翌日'}],events:[{id:'e',name:'相談会'}]}))
  await waitFor(()=>expect(result.current.marks).toEqual([{id:'m',name:'要折り返し',status:'archived'}]))
  expect(mocks.marks).toHaveBeenCalledWith('a',expect.objectContaining({includeArchived:true}))
  expect.soft(result.current.templates?.[0]).toMatchObject({folderId:'folder-1',messageType:'text',messageContent:'本文の見本'})
  expect(mocks.templates).toHaveBeenCalledWith(undefined,'a')
  expect(mocks.reminders).toHaveBeenCalledWith({accountId:'a'})
  expect(mocks.events).toHaveBeenCalledWith('a',{limit:200})
  // 同じ候補を二重に取りに行かない。
  expect(mocks.templates).toHaveBeenCalledTimes(1)
  expect(mocks.reminders).toHaveBeenCalledTimes(1)
  expect(mocks.events).toHaveBeenCalledTimes(1)
})
