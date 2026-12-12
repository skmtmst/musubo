// @vitest-environment happy-dom
import {act,cleanup,renderHook,waitFor} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {useFriendInfoTags} from './use-friend-info-tags'
const f=vi.hoisted(()=>({list:vi.fn(),create:vi.fn(),add:vi.fn()}))
vi.mock('@/lib/api',async original=>{const a=await original<typeof import('@/lib/api')>();return {...a,api:{...a.api,tags:{list:f.list,create:f.create},friends:{...a.api.friends,addTag:f.add}}}})
afterEach(()=>{cleanup();vi.clearAllMocks()})
it('タグ候補と両方の作成経路に受信箱の店を渡す',async()=>{
 f.list.mockResolvedValue({success:true,data:[]})
 f.create.mockResolvedValue({success:true,data:{id:'t',name:'タグ',color:'#123456'}})
 f.add.mockResolvedValue({success:true})
 const {result}=renderHook(()=>useFriendInfoTags({friendId:'friend',accountId:'shop',targetKey:'shop:friend',effectiveTags:[],setLocalTags:vi.fn(),setMemoSaving:vi.fn(),beginChange:()=>()=>true}))
 await waitFor(()=>expect(f.list).toHaveBeenCalledWith({accountId:'shop'}))
 await act(async()=>{await result.current.createTagForPicker('タグ')})
 expect(f.create).toHaveBeenLastCalledWith({name:'タグ',lineAccountId:'shop'})
 await act(async()=>{await result.current.createAndAddTag('別タグ')})
 expect(f.create).toHaveBeenLastCalledWith({name:'別タグ',lineAccountId:'shop'})
})
it('全部の店の受信箱でも友だち本人の店でタグを読んで作る',async()=>{
 f.list.mockResolvedValue({success:true,data:[]})
 f.create.mockResolvedValue({success:true,data:{id:'new',name:'タグ',color:'#123456'}})
 const {result}=renderHook(()=>useFriendInfoTags({friendId:'friend',accountId:null,friendAccountId:'friend-shop',targetKey:':friend',effectiveTags:[],setLocalTags:vi.fn(),setMemoSaving:vi.fn(),beginChange:()=>()=>true}))
 await waitFor(()=>expect(f.list).toHaveBeenCalledWith({accountId:'friend-shop'}))
 await act(async()=>{await result.current.createTagForPicker('タグ')})
 expect(f.create).toHaveBeenCalledWith({name:'タグ',lineAccountId:'friend-shop'})
})
