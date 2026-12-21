import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks=vi.hoisted(()=>({list:vi.fn(),get:vi.fn()}))
vi.mock('@/lib/api/helpers/gap1',()=>({lineSenderApi:{list:mocks.list}}))
vi.mock('@/lib/api',()=>({api:{templates:{get:mocks.get}}}))
import { applyBroadcastTemplate } from './broadcast-apply-template'
import type { BroadcastTemplateOption } from '@/lib/broadcast-template'
const template:BroadcastTemplateOption={id:'t',name:'本文',category:'general',accountId:'a',messageType:'text',messageContent:'案内',senderId:'s'}
function context(){return {selectedAccountId:'a',selectedAccountIdRef:{current:'a'},templateApplyLock:{current:false},setComposerBusy:vi.fn(),setShowTemplatePicker:vi.fn(),setTemplateApplyError:vi.fn(),placeTemplateBubble:vi.fn(()=>true),onApplied:vi.fn(),saveErrors:{capture:vi.fn(()=>false)} as never}}
beforeEach(()=>{vi.clearAllMocks();mocks.list.mockResolvedValue({success:true,data:[{id:'s',status:'active'}]})})
describe('テンプレートと送り手を一緒に反映する',()=>{
 it('無効な送り手なら本文も送り手も変更しない',async()=>{const ctx=context();mocks.list.mockResolvedValue({success:true,data:[]});await applyBroadcastTemplate(ctx,template);expect(ctx.placeTemplateBubble).not.toHaveBeenCalled();expect(ctx.onApplied).not.toHaveBeenCalled();expect(ctx.setTemplateApplyError).toHaveBeenCalledWith(expect.stringContaining('送り手は現在使えません'))})
 it('取得に失敗しても現在の送り手を保つ',async()=>{const ctx=context();mocks.list.mockRejectedValue(new Error('offline'));await applyBroadcastTemplate(ctx,template);expect(ctx.onApplied).not.toHaveBeenCalled();expect(ctx.placeTemplateBubble).not.toHaveBeenCalled();expect(ctx.templateApplyLock.current).toBe(false)})
 it('本文の変換や配置に失敗しても送り手を変えない',async()=>{const ctx=context();await applyBroadcastTemplate(ctx,{...template,messageType:'image',messageContent:'invalid'});expect(ctx.onApplied).not.toHaveBeenCalled();ctx.placeTemplateBubble.mockReturnValue(false);await applyBroadcastTemplate(ctx,template);expect(ctx.onApplied).not.toHaveBeenCalled()})
 it('配置成功後だけ送り手を引き継ぎ、送り手なしは店の名前に戻す',async()=>{const ctx=context();await applyBroadcastTemplate(ctx,template);expect(ctx.onApplied).toHaveBeenLastCalledWith('s');expect(ctx.placeTemplateBubble.mock.invocationCallOrder[0]).toBeLessThan(ctx.onApplied.mock.invocationCallOrder[0]);await applyBroadcastTemplate(ctx,{...template,senderId:null});expect(ctx.onApplied).toHaveBeenLastCalledWith('')})
 it('別アカウントのテンプレートは反映しない',async()=>{const ctx=context();await applyBroadcastTemplate(ctx,{...template,accountId:'other'});expect(ctx.onApplied).not.toHaveBeenCalled();expect(ctx.placeTemplateBubble).not.toHaveBeenCalled()})
})
