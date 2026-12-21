/** Playwright は初期化を全 iframe にも実行する。管理画面の認証は親文書だけ。 */
export function seedAdminStorage(values) {
  if (window !== window.top) return
  for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
}
