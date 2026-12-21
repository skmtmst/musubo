import {it,expect,vi} from 'vitest'
const f=vi.hoisted(()=>({folder:vi.fn()}))
vi.mock('@line-crm/db',async original=>({...await original<typeof import('@line-crm/db')>(),getFolderById:f.folder}))
import {validateReminderFolder} from './reminders-definition.js'
const db={} as D1Database
it.each(['other-shop',null])('別店や所有店のないフォルダを拒否する: %s',async(account_id)=>{
 f.folder.mockResolvedValue({id:'folder',kind:'reminder',account_id})
 expect(await validateReminderFolder(db,'folder','shop')).not.toBeNull()
})
it('同じ店のフォルダと未分類を許可する',async()=>{
 f.folder.mockResolvedValue({id:'folder',kind:'reminder',account_id:'shop'})
 expect(await validateReminderFolder(db,'folder','shop')).toBeNull()
 expect(await validateReminderFolder(db,null,'shop')).toBeNull()
})
it('共有フォルダは一覧で見える権限の人に限り保存できる',async()=>{
 f.folder.mockResolvedValue({id:'shared',kind:'reminder',account_id:null})
 expect(await validateReminderFolder(db,'shared','shop',async()=>true)).toBeNull()
 expect(await validateReminderFolder(db,'shared','shop',async()=>false)).not.toBeNull()
 f.folder.mockResolvedValue({id:'other',kind:'reminder',account_id:'other-shop'})
 expect(await validateReminderFolder(db,'other','shop',async()=>true)).not.toBeNull()
})
