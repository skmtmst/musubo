// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest'
import { clearBrowserPushOnLogout, releaseBrowserDevice } from './operator-push-device'
function setup(scriptURL: string, getSubscription = vi.fn().mockResolvedValue(null)) {
 Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{getRegistration:vi.fn().mockResolvedValue({active:{scriptURL},pushManager:{getSubscription}})}})
}
afterEach(()=>{vi.useRealTimers();localStorage.clear();vi.restoreAllMocks()})
test('解除に失敗しても本人ごとの端末IDを消しほかの保存は残す',async()=>{
 setup(`${location.origin}/operator-push-sw.js`,vi.fn().mockRejectedValue(new Error('offline')))
 localStorage.setItem('musubo:notification-device:A','old-A');localStorage.setItem('musubo:notification-device:B','old-B');localStorage.setItem('other','keep')
 await expect(clearBrowserPushOnLogout()).resolves.toBeUndefined();expect(localStorage.getItem('musubo:notification-device:A')).toBeNull();expect(localStorage.getItem('musubo:notification-device:B')).toBeNull();expect(localStorage.getItem('other')).toBe('keep')
})
test('別の用途の処理に登録された購読は解除しない',async()=>{
 const unsubscribe=vi.fn(),read=vi.fn().mockResolvedValue({unsubscribe});setup(`${location.origin}/other-sw.js`,read)
 await releaseBrowserDevice();expect(read).not.toHaveBeenCalled();expect(unsubscribe).not.toHaveBeenCalled()
})
test('解除の待ち時間を限り後から返っても次の人の購読を外さない',async()=>{
 vi.useFakeTimers();let resolve!: (value:{unsubscribe:ReturnType<typeof vi.fn>})=>void
 const unsubscribe=vi.fn(),read=vi.fn(()=>new Promise(r=>{resolve=r}));setup(`${location.origin}/operator-push-sw.js`,read)
 const task=clearBrowserPushOnLogout();await vi.advanceTimersByTimeAsync(2000);await task;resolve({unsubscribe});await Promise.resolve();expect(unsubscribe).not.toHaveBeenCalled()
})
