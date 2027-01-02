// @vitest-environment happy-dom
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { storeAdminSession } from './admin-session'
import {
  clearStoreDeviceOperatorAndLock,
  getStoreDeviceLastServerTouchAt,
  getStoreDevicePendingLogout,
  setStoreDeviceLockReason,
  setStoreDevicePendingLogout,
} from './store-device-operator-state'
import {
  confirmStoreDeviceLogoutAfterReconnect,
  flushUrgentStoreDeviceServerTouchOnOnline,
  notifyStoreDeviceServerTouchIfDue,
  returnToStoreDeviceLoginIfDenied,
  finishStoreDeviceServerLogout,
  captureStoreDeviceSessionTarget,
  revokeStoreDeviceServerSession,
  resetStoreDeviceServerTouchStateForTest,
} from './store-device-session-revoke'
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); clearStoreDeviceOperatorAndLock(); resetStoreDeviceServerTouchStateForTest(); storeAdminSession('first'); localStorage.setItem('lh_store_device_revoke_target', 'a'.repeat(64)); setStoreDeviceLockReason('manual'); setStoreDevicePendingLogout(true) })
afterEach(() => {
  resetStoreDeviceServerTouchStateForTest()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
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

it('25〜30分無操作の直後に触った瞬間に通信断が起きても送信済み時刻を進めず、5分待たずに実操作時刻で1回だけ再送する', async () => {
  vi.useFakeTimers()
  const baseMs = Date.parse('2026-10-01T09:00:00.000Z')
  vi.setSystemTime(new Date(baseMs))
  setStoreDeviceLockReason(null)
  setStoreDevicePendingLogout(false)
  localStorage.removeItem('lh_store_device_revoke_target')

  let failNetwork = false
  const touchUrls: string[] = []
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/auth/session?touch=1')) {
      touchUrls.push(url)
      if (failNetwork) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({ success: true, data: { sessionTarget: 'c'.repeat(64) } }), { status: 200 })
    }
    return new Response('{}', { status: 200 })
  })
  vi.stubGlobal('fetch', fetcher)

  // t=0: 初回操作 → 即時送信成功。応答から失効照合値も補完保存される
  notifyStoreDeviceServerTouchIfDue(Date.now())
  await vi.advanceTimersByTimeAsync(0)
  expect(touchUrls).toHaveLength(1)
  expect(touchUrls[0]).toContain('elapsedMs=0')
  expect(getStoreDeviceLastServerTouchAt()).toBe(baseMs)
  expect(localStorage.getItem('lh_store_device_revoke_target')).toBe('c'.repeat(64))

  // t=1分: 操作 → 5分スロットルにより t=5分 で elapsedMs=240000（4分前）として送信される
  vi.advanceTimersByTime(60_000)
  notifyStoreDeviceServerTouchIfDue(Date.now())
  expect(touchUrls).toHaveLength(1)

  await vi.advanceTimersByTimeAsync(4 * 60_000)
  expect(touchUrls).toHaveLength(2)
  expect(touchUrls[1]).toContain('elapsedMs=240000')
  // サーバーが実際に記録した操作時刻（t=1分）と一致している（t=5分へ水増ししない）
  expect(getStoreDeviceLastServerTouchAt()).toBe(baseMs + 60_000)

  // t=26分（最後の操作 t=1分 から25分無操作・サーバー残り寿命5分）に触った瞬間、通信断で失敗
  await vi.advanceTimersByTimeAsync(21 * 60_000)
  failNetwork = true
  notifyStoreDeviceServerTouchIfDue(Date.now())
  await Promise.resolve()
  expect(touchUrls).toHaveLength(3)
  // 失敗した通信では lastServerTouchAt を t=26分 へ進めない
  expect(getStoreDeviceLastServerTouchAt()).toBe(baseMs + 60_000)

  // 3秒後に通信が戻れば、5分後の t=31分（サーバー失効時刻）を待たず自動で1回だけ elapsedMs=3000 付きで届く
  failNetwork = false
  await vi.advanceTimersByTimeAsync(3_000)
  expect(touchUrls).toHaveLength(4)
  expect(touchUrls[3]).toContain('elapsedMs=3000')
  expect(getStoreDeviceLastServerTouchAt()).toBe(baseMs + 26 * 60_000)

  // その後放置している間は追加送信しない
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(touchUrls).toHaveLength(4)
})

it('29分50秒無操作でオフライン中に触り、数秒後にオンライン復帰した場合は30分境界前に1回送り、30分00秒を超えたら絶対に送らない', async () => {
  vi.useFakeTimers()
  const baseMs = Date.parse('2026-10-01T09:00:00.000Z')
  vi.setSystemTime(new Date(baseMs))
  setStoreDeviceLockReason(null)
  setStoreDevicePendingLogout(false)

  let online = true
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  })

  const touchUrls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/auth/session?touch=1')) touchUrls.push(url)
    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }))

  // t=0: 初回操作
  notifyStoreDeviceServerTouchIfDue(Date.now())
  await Promise.resolve()
  expect(touchUrls).toHaveLength(1)

  // t=29分50秒: 一瞬オフラインの状態で人が触る
  await vi.advanceTimersByTimeAsync(29 * 60_000 + 50_000)
  online = false
  notifyStoreDeviceServerTouchIfDue(Date.now())
  expect(touchUrls).toHaveLength(1)

  // 5秒後（t=29分55秒、元の30分期限の5秒前）にオンライン復帰 → 即座に elapsedMs=5000 で1回送る
  await vi.advanceTimersByTimeAsync(5_000)
  online = true
  flushUrgentStoreDeviceServerTouchOnOnline(Date.now())
  await Promise.resolve()
  expect(touchUrls).toHaveLength(2)
  expect(touchUrls[1]).toContain('elapsedMs=5000')
  expect(getStoreDeviceLastServerTouchAt()).toBe(baseMs + 29 * 60_000 + 50_000)

  // さらにオフラインで触った後、30分00秒ちょうど（1_800_000ms）以上通信が戻らなかった場合は絶対にサーバーを延ばさない
  await vi.advanceTimersByTimeAsync(25 * 60_000)
  online = false
  notifyStoreDeviceServerTouchIfDue(Date.now())
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  online = true
  flushUrgentStoreDeviceServerTouchOnOnline(Date.now())
  await Promise.resolve()
  expect(touchUrls).toHaveLength(2)
})

it('後追いタイマー発火時に通信断で未達だった実操作は、直後に連打せず20分経過時点で1回だけ実操作時刻のまま補完する', async () => {
  vi.useFakeTimers()
  const baseMs = Date.parse('2026-10-01T09:00:00.000Z')
  vi.setSystemTime(new Date(baseMs))
  setStoreDeviceLockReason(null)
  setStoreDevicePendingLogout(false)

  let online = true
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  })

  const touchUrls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/auth/session?touch=1')) touchUrls.push(url)
    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }))

  // t=0: 初回操作成功
  notifyStoreDeviceServerTouchIfDue(Date.now())
  await Promise.resolve()
  expect(touchUrls).toHaveLength(1)

  // t=4分30秒: 人が操作（後追いタイマーは t=5分）
  await vi.advanceTimersByTimeAsync(4 * 60_000 + 30_000)
  notifyStoreDeviceServerTouchIfDue(Date.now())

  // t=5分: ちょうどオフラインで後追い送信が不発
  online = false
  await vi.advanceTimersByTimeAsync(30_000)
  expect(touchUrls).toHaveLength(1)

  // t=6分: 通信は戻るが人は触っていない。残り寿命に余裕がある間（t=19分59秒まで）は送らない
  await vi.advanceTimersByTimeAsync(60_000)
  online = true
  await vi.advanceTimersByTimeAsync(13 * 60_000 + 59_000)
  expect(touchUrls).toHaveLength(1)

  // t=20分00秒（サーバー確認時刻 t=0 から20分）：未達だった t=4分30秒 の操作を elapsedMs=930000（15分30秒前）で1回だけ補完
  await vi.advanceTimersByTimeAsync(1_000)
  expect(touchUrls).toHaveLength(2)
  expect(touchUrls[1]).toContain('elapsedMs=930000')
  expect(getStoreDeviceLastServerTouchAt()).toBe(baseMs + 4 * 60_000 + 30_000)
})

it('通常8時間（1分ごとの人間操作・480分）のサーバー通知回数は97回から増えない', async () => {
  vi.useFakeTimers()
  const baseMs = Date.parse('2026-10-01T09:00:00.000Z')
  vi.setSystemTime(new Date(baseMs))
  setStoreDeviceLockReason(null)
  setStoreDevicePendingLogout(false)

  let touchCount = 0
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('/api/auth/session?touch=1')) {
      touchCount += 1
    }
    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }))

  for (let minute = 0; minute <= 480; minute += 1) {
    if (minute > 0) {
      await vi.advanceTimersByTimeAsync(60_000)
    }
    notifyStoreDeviceServerTouchIfDue(Date.now())
    await Promise.resolve()
  }

  expect(touchCount).toBe(97)
})

it('端末の壁時計が過去へ戻されても単調増加時計で30分超過を判定し、期限切れ操作を絶対に送らない', async () => {
  vi.useFakeTimers()
  const baseMs = Date.parse('2026-10-01T09:00:00.000Z')
  vi.setSystemTime(new Date(baseMs))
  setStoreDeviceLockReason(null)
  setStoreDevicePendingLogout(false)

  let online = false
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  })

  const touchUrls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/auth/session?touch=1')) touchUrls.push(url)
    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }))

  // t=0: オフライン中に操作（未確認の操作1件が記録される）
  notifyStoreDeviceServerTouchIfDue(Date.now())

  // 実時間で30分経過（performance.now は +30分進む）
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  // 壁時計だけを15分過去（baseMs + 15分）へ巻き戻す
  vi.setSystemTime(new Date(baseMs + 15 * 60_000))

  // オンライン復帰しても単調増加時計で30分経過しているため1回も送らない
  online = true
  flushUrgentStoreDeviceServerTouchOnOnline(Date.now())
  await Promise.resolve()
  expect(touchUrls).toHaveLength(0)
})

it('別タブが先にサーバー通知やロックを完了した場合は保留タイマー発火時に重複送信しない', async () => {
  vi.useFakeTimers()
  const baseMs = Date.parse('2026-10-01T09:00:00.000Z')
  vi.setSystemTime(new Date(baseMs))
  setStoreDeviceLockReason(null)
  setStoreDevicePendingLogout(false)

  const touchUrls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/auth/session?touch=1')) touchUrls.push(url)
    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }))

  // t=0: タブAで初回送信
  notifyStoreDeviceServerTouchIfDue(Date.now())
  await Promise.resolve()
  expect(touchUrls).toHaveLength(1)

  // t=1分: タブAで操作（後追いタイマー予約）
  await vi.advanceTimersByTimeAsync(60_000)
  notifyStoreDeviceServerTouchIfDue(Date.now())

  // t=3分: 別タブBがより新しい操作時刻（t=3分）をサーバーへ通知済みになり storage が同期される
  await vi.advanceTimersByTimeAsync(2 * 60_000)
  localStorage.setItem('lh_store_device_last_server_touch_at', String(baseMs + 3 * 60_000))
  window.dispatchEvent(
    new StorageEvent('storage', {
      key: 'lh_store_device_last_server_touch_at',
      newValue: String(baseMs + 3 * 60_000),
    }),
  )

  // t=5分になってもタブAの古い t=1分 操作では重複送信しない
  await vi.advanceTimersByTimeAsync(2 * 60_000)
  expect(touchUrls).toHaveLength(1)
})
