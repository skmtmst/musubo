import { clearBrowserPushOnLogout } from './operator-push-device'
import { forgetStaffIdentity } from './staff-identity-state'
import { adminSessionHeaders, clearAdminSession } from './admin-session'
import { resetAuthSelectionCleared } from './hq-navigation'
import { clearCommonCaches } from './common-caches'
import { forgetAuthCheck } from './auth-check-marker'
import { clearStoreDeviceOperatorAndLock } from './store-device-operator-state'

/**
 * ログアウト。共通トップバーと、統括の左下アカウントメニューが同じものを呼ぶ。
 *
 * サーバーのセッションを消し、手元に残した名前・権限・CSRF も消してから
 * ログイン画面へ移る。通信に失敗しても手元の後始末は必ず行う。
 */
/** `loginPath` は行き先。運営コンソール（★管理画面 37）からは '/ops/login' を渡す。 */
export async function logoutAndGoToLogin(loginPath: string = '/login', serverAlreadyRevoked = false): Promise<void> {
  await clearBrowserPushOnLogout()
  try {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL
    if (apiUrl && !serverAlreadyRevoked) {
      await fetch(`${apiUrl}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: adminSessionHeaders(),
      })
    }
  } catch {
    // 通信に失敗しても、手元の後始末は必ず行う
  }
  try {
    localStorage.removeItem('lh_store_device_relogin_requested')
    localStorage.removeItem('lh_api_key')
    localStorage.removeItem('lh_csrf')
    localStorage.removeItem('lh_staff_name')
    localStorage.removeItem('lh_staff_role')
    localStorage.removeItem('lh_staff_permissions')
    localStorage.removeItem('lh_staff_view_permissions')
    resetAuthSelectionCleared(localStorage, sessionStorage)
  } catch {
    // ストレージが使えなくても、行き先だけは変える
  }
  forgetStaffIdentity()
  clearAdminSession()
  clearStoreDeviceOperatorAndLock()
  // 読み直しで中身を先に出す印も捨てる（ログアウト後に画面を出さない）。
  forgetAuthCheck()
  // 使い回していた共通の答えを捨てる（次のログインで古い権限を見せない）。
  // ふつうはこの後の画面遷移で破棄されるが、遷移に失敗しても残さない。
  clearCommonCaches()
  window.location.href = loginPath
}
