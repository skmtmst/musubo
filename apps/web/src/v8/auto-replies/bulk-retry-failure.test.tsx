// @vitest-environment happy-dom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';

const f=vi.hoisted(()=>({runs:vi.fn(),retry:vi.fn()}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn(),replace:vi.fn()}),useSearchParams:()=>new URLSearchParams('')}));
vi.mock('@/components/shell/page-chrome',()=>({usePageTitle:()=>{},usePageCrumbs:()=>{}}));
vi.mock('@/lib/staff-role',async(o)=>({...await o<typeof import('@/lib/staff-role')>(),useStaffRole:()=> 'owner'}));
vi.mock('@/lib/api',async(o)=>({...await o<typeof import('@/lib/api')>(),api:{autoReplies:{runs:f.runs,retryRun:f.retry}}}));
import Runs from '@/v8/auto-replies/runs';
import {verifiedStaffRole} from '@/test-utils/verified-staff-role';
import {forgetStaffIdentity} from '@/lib/staff-identity-state';
import {forgetSessionSnapshot} from '@/lib/session-snapshot';
let root:ReturnType<typeof createRoot>,host:HTMLDivElement;
beforeEach(()=>{
 forgetSessionSnapshot();verifiedStaffRole('owner');
 vi.clearAllMocks();window.history.replaceState(null,'','/');(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
 f.runs.mockResolvedValue({success:true,data:{rule:{id:'rule-synthetic',name:'synthetic',isActive:false},items:[{id:'run-synthetic',occurredAt:'2026-10-01T00:00:00Z',friendName:'synthetic',status:'failed',canRetry:true,actionSummary:{failed:1},durationMs:1,triggerLabel:'synthetic'}],pagination:{total:1},summary:{errors:1,monthHits:1,totalHits:1,handovers:0},handovers:{waiting:0,inProgress:0,completed:0},triggerBreakdown:[]}});
 f.retry.mockRejectedValue(new Error('synthetic ordinary failure'));
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();forgetStaffIdentity();forgetSessionSnapshot()});
it('OPS-C02 auto reply ordinary failure is presented as no retryable work',async()=>{
 await act(async()=>root.render(<Runs/>));
 const b=[...host.querySelectorAll('button')].find(x=>x.textContent?.includes('失敗した処理をもう一度'));
 expect(b).toBeTruthy();await act(async()=>{b!.click()});
 expect(f.retry).toHaveBeenCalledWith('run-synthetic');
 expect(host.textContent).toContain('1 件をもう一度実行できませんでした');expect(host.textContent).not.toContain('もう一度実行できる処理はありませんでした。');
});

it('送達不明は要確認と確認方法を表示し、canRetryが残っていても再実行しない', async()=>{
 const response = await f.runs();
 response.data.items[0].errorCode = 'delayed_delivery_unknown';
 f.runs.mockResolvedValue(response);
 await act(async()=>root.render(<Runs/>));
 expect(host.textContent).toContain('要確認');
 expect(host.textContent).toContain('届いたか確認できないため');
 expect(host.textContent).toContain('相手に到着を確認');
 expect([...host.querySelectorAll('button')].some(x=>x.textContent?.includes('失敗した処理をもう一度'))).toBe(false);
 const menu=host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
 if(menu) await act(async()=>menu.click());
 expect(host.textContent).not.toContain('もう一度実行');
 expect(f.retry).not.toHaveBeenCalled();
});

it('まとめて実行し直す途中でページを移ったら、残りの行は実行しない', async()=>{
 const response = await f.runs();
 const second = {...response.data.items[0], id:'run-synthetic-2'};
 response.data.items = [response.data.items[0], second];
 response.data.pagination = {total:40};
 f.runs.mockResolvedValue(response);
 let release:(value:unknown)=>void = ()=>{};
 f.retry.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve}));
 await act(async()=>root.render(<Runs/>));
 const b=[...host.querySelectorAll('button')].find(x=>x.textContent?.includes('失敗した処理をもう一度'));
 await act(async()=>{b!.click()});
 expect(f.retry).toHaveBeenCalledTimes(1);
 await act(async()=>{window.history.replaceState(null,'','/?page=2');window.dispatchEvent(new PopStateEvent('popstate'))});
 await act(async()=>{release({success:true})});
 await act(async()=>{});
 expect(f.retry).toHaveBeenCalledTimes(1);
 expect(f.retry).not.toHaveBeenCalledWith('run-synthetic-2');
});

it('まとめて実行し直す途中で権限が無いと断られたら、済んだ件数も伝えて一覧を読み直す', async()=>{
 const response = await f.runs();
 const second = {...response.data.items[0], id:'run-synthetic-2'};
 response.data.items = [response.data.items[0], second];
 f.runs.mockResolvedValue(response);
 const {ApiError} = await import('@/lib/api');
 f.retry.mockReset();
 f.retry.mockResolvedValueOnce({success:true}).mockRejectedValueOnce(new ApiError(403, 'forbidden'));
 await act(async()=>root.render(<Runs/>));
 const loadsBefore = f.runs.mock.calls.length;
 const b=[...host.querySelectorAll('button')].find(x=>x.textContent?.includes('失敗した処理をもう一度'));
 await act(async()=>{b!.click()});
 await act(async()=>{});
 expect(f.retry).toHaveBeenCalledTimes(2);
 expect(host.textContent).toContain('失敗した処理を1 件もう一度実行しました。');
 expect(f.runs.mock.calls.length).toBeGreaterThan(loadsBefore);
});
