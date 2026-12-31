// @vitest-environment happy-dom
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { storeAdminSession } from './admin-session'
import { clearStoreDeviceOperatorAndLock, getStoreDevicePendingLogout, setStoreDeviceLockReason, setStoreDevicePendingLogout } from './store-device-operator-state'
import { confirmStoreDeviceLogoutAfterReconnect, returnToStoreDeviceLoginIfDenied, finishStoreDeviceServerLogout, captureStoreDeviceSessionTarget, revokeStoreDeviceServerSession, resetStoreDeviceServerTouchStateForTest } from './store-device-session-revoke'
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); clearStoreDeviceOperatorAndLock(); resetStoreDeviceServerTouchStateForTest(); storeAdminSession('first'); localStorage.setItem('lh_store_device_revoke_target', 'a'.repeat(64)); setStoreDeviceLockReason('manual'); setStoreDevicePendingLogout(true) })
afterEach(() => vi.unstubAllGlobals())
it('通信断と再読込後も対象とロックを保持し、成功後だけ待ちを解除する', async () => {
  const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(new Response('{}'))
  vi.stubGlobal('fetch', fetcher)
  expect(await revokeStoreDeviceServerSession()).toBe(false)
  expect(getStoreDevicePendingLogout()).toBe(true)
  expect(localStorage.getItem('lh_store_device_locked')).toBe('manual')
  expect(localStorage.getItem('lh_store_device_revoke_target')).toBe('a'.repeat(64))
  expect(await revokeStoreDeviceServerSession()).toBe(true)
  expect(getStoreDevicePendingLogout()).toBe(false)
})
it('別のログインへ切り替わっても元の対象だけ再送し新しい資格情報を消さない', async () => {
  const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(new Response('{}'))
  vi.stubGlobal('fetch', fetcher)
  await revokeStoreDeviceServerSession()
  storeAdminSession('second')
  await revokeStoreDeviceServerSession()
  expect(fetcher.mock.calls[1][0]).toContain('sessionTarget='+'a'.repeat(64))
  expect(fetcher.mock.calls[1][1].credentials).toBe('include')
  expect(sessionStorage.getItem('lh_admin_session_fallback')).toBe('second')
})
it('同時再送は一つで既失効も成功として止まる', async () => {
  const fetcher = vi.fn(async () => new Response('{}', { status: 401 }))
  vi.stubGlobal('fetch', fetcher)
  expect(await Promise.all([revokeStoreDeviceServerSession(), revokeStoreDeviceServerSession()])).toEqual([true,true])
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(getStoreDevicePendingLogout()).toBe(false)
})

it('Cookieだけの端末も照合値を取得して失効し、期限切れも解除へ進める', async () => {
  sessionStorage.clear()
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({data:{sessionTarget:'b'.repeat(64)}}))).mockResolvedValueOnce(new Response('{}')).mockResolvedValueOnce(new Response('{}',{status:401})).mockResolvedValue(new Response('{}'))
  vi.stubGlobal('fetch', fetcher)
  expect(await captureStoreDeviceSessionTarget()).toBe(true)
  expect(await revokeStoreDeviceServerSession()).toBe(true)
  expect(localStorage.getItem('lh_store_device_revoke_target')).toBeNull()
  expect(await captureStoreDeviceSessionTarget()).toBe(true)
  expect(await revokeStoreDeviceServerSession()).toBe(true)
})

it('人が選ぶログアウトはタブAの失効後にCookieBを読み直して失効する', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push(url)
    if (url.endsWith('/api/auth/session')) {
      if ('Authorization' in (init.headers ?? {})) return new Response('{}', {status:401})
      return new Response(JSON.stringify({data:{sessionTarget:'b'.repeat(64)}}))
    }
    return new Response('{}')
  }))
  expect(await finishStoreDeviceServerLogout()).toBe(true)
  expect(calls.filter(x=>x.includes('sessionTarget='))).toEqual(expect.arrayContaining([expect.stringContaining('a'.repeat(64)),expect.stringContaining('b'.repeat(64))]))
  expect(getStoreDevicePendingLogout()).toBe(false)
})
it('対象なしで通信断になっても復帰後に取得し直して終了できる', async () => {
  localStorage.removeItem('lh_store_device_revoke_target')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('offline')))
  expect(await finishStoreDeviceServerLogout()).toBe(false)
  expect(getStoreDevicePendingLogout()).toBe(true)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}',{status:401})))
  expect(await finishStoreDeviceServerLogout()).toBe(true)
  expect(getStoreDevicePendingLogout()).toBe(false)
})

it('最初の失効直後に通信が切れても待ちの印を残して復帰後に完了する', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{}')).mockRejectedValueOnce(new TypeError('offline')))
  expect(await finishStoreDeviceServerLogout()).toBe(false)
  expect(getStoreDevicePendingLogout()).toBe(true)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}',{status:401})))
  expect(await finishStoreDeviceServerLogout()).toBe(true)
  expect(getStoreDevicePendingLogout()).toBe(false)
})
it('古い200応答は人が選んだ時だけ照合なしログアウトで終える', async () => {
  localStorage.removeItem('lh_store_device_revoke_target')
  const fetcher = vi.fn(async () => new Response(JSON.stringify({data:{}})))
  vi.stubGlobal('fetch', fetcher)
  expect(await finishStoreDeviceServerLogout()).toBe(false)
  expect(fetcher.mock.calls.length).toBe(1)
  expect(await finishStoreDeviceServerLogout(true)).toBe(true)
  expect(fetcher.mock.calls.some(args=>String(args[0]).endsWith('/api/auth/logout'))).toBe(true)
  expect(getStoreDevicePendingLogout()).toBe(false)
})
it.each([400,403,404,429])('資格情報が%dで拒否されても人は再ログインへ戻れる', async status => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}',{status})))
  expect(await finishStoreDeviceServerLogout()).toBe(false)
  expect(await finishStoreDeviceServerLogout(true)).toBe(false)
  expect(returnToStoreDeviceLoginIfDenied()).toBe(true)
  expect(localStorage.getItem('lh_store_device_locked')).toBe('manual')
})
it.each([500,502,503])('手動でも%dの時は照合なしログアウトへ逃げず待機する', async status => {
  const fetcher = vi.fn(async () => new Response('{}',{status}))
  vi.stubGlobal('fetch', fetcher)
  expect(await finishStoreDeviceServerLogout(true)).toBe(false)
  expect(getStoreDevicePendingLogout()).toBe(true)
  expect(fetcher.mock.calls.every(args=>String(args[0]).includes('sessionTarget='))).toBe(true)
})
it('古い200応答でも照合なしログアウトが5xxや通信断なら待機する', async () => {
  localStorage.removeItem('lh_store_device_revoke_target')
  const fetcher = vi.fn(async (url:string) => url.endsWith('/api/auth/session') ? new Response('{"data":{}}') : new Response('{}',{status:503}))
  vi.stubGlobal('fetch', fetcher)
  expect(await finishStoreDeviceServerLogout(true)).toBe(false)
  expect(getStoreDevicePendingLogout()).toBe(true)
  vi.stubGlobal('fetch', vi.fn(async (url:string)=>{if(url.endsWith('/api/auth/session')) return new Response('{"data":{}}'); throw new TypeError('offline')}))
  expect(await finishStoreDeviceServerLogout(true)).toBe(false)
  expect(getStoreDevicePendingLogout()).toBe(true)
})

it('復帰時にCookieBが残っても読取だけでロックを保ち、Bを対象へ登録しない', async () => {
  const fetcher=vi.fn(async (url:string)=>new Response(JSON.stringify({data:{sessionTarget:'b'.repeat(64)}})))
  vi.stubGlobal('fetch',fetcher)
  expect(await confirmStoreDeviceLogoutAfterReconnect()).toBe('active')
  expect(localStorage.getItem('lh_store_device_revoke_target')).toBeNull()
  expect(await confirmStoreDeviceLogoutAfterReconnect()).toBe('active')
  expect(fetcher.mock.calls.filter(args=>String(args[0]).includes('/api/auth/logout'))).toHaveLength(0)
  expect(getStoreDevicePendingLogout()).toBe(true)
})
it('対象なしでも復帰確認が401なら終了し、5xxや通信断なら待機する', async () => {
  localStorage.removeItem('lh_store_device_revoke_target')
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(new Response('{}',{status:503})).mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(new Response('{}',{status:401})))
  expect(await confirmStoreDeviceLogoutAfterReconnect()).toBe('waiting')
  expect(await confirmStoreDeviceLogoutAfterReconnect()).toBe('waiting')
  expect(await confirmStoreDeviceLogoutAfterReconnect()).toBe('done')
})
it('照合ありが403でも古いCSRFを送らず従来ログアウトを試す', async () => {
  localStorage.setItem('lh_csrf','obsolete-fixture')
  vi.stubGlobal('fetch',vi.fn(async (url:string,init:RequestInit)=>{
    if(url.includes('sessionTarget='))return new Response('{}',{status:403})
    if(url.endsWith('/api/auth/session'))return new Response(JSON.stringify({data:{sessionTarget:'a'.repeat(64)}}))
    expect(init.headers).not.toHaveProperty('X-CSRF-Token')
    return new Response('{}')
  }))
  expect(await finishStoreDeviceServerLogout(true)).toBe(true)
})

it('旧Workerが対象照合に未対応なら自動POSTせず新しいログインを守る', async () => {
  const fetcher=vi.fn(async()=>new Response('{"data":{}}'))
  vi.stubGlobal('fetch',fetcher)
  expect(await revokeStoreDeviceServerSession(true)).toBe(false)
  expect(fetcher.mock.calls.every(args=>String(args[0]).endsWith('/api/auth/session'))).toBe(true)
  expect(getStoreDevicePendingLogout()).toBe(true)
})

it.each([200,401,403,503])('対象を指定した終了要求の応答 %s で待ちの印を更新する',async(status)=>{
  const fetcher=vi.fn(async()=>new Response('{}',{status}));
  vi.stubGlobal('fetch',fetcher);
  const success=status===200||status===401;
  expect(await revokeStoreDeviceServerSession()).toBe(success);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/api/auth/logout?sessionTarget='+'a'.repeat(64)),expect.objectContaining({method:'POST',credentials:'include',body:'{}'}));
  expect(getStoreDevicePendingLogout()).toBe(!success);
  expect(localStorage.getItem('lh_store_device_revoke_target')).toBe(success?null:'a'.repeat(64));
  expect(localStorage.getItem('lh_store_device_locked')).toBe('manual');
});
